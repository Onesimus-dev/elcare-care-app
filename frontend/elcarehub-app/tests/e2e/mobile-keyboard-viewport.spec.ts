import { test, expect, Page } from '@playwright/test';

/**
 * Mobile keyboard & viewport E2E coverage (#1234)
 *
 * Verifies that primary forms and modals remain usable when the virtual
 * keyboard reduces the viewport height, and that closing a modal restores
 * the page scroll position.
 */

const MOBILE_VIEWPORT = { width: 320, height: 568 };
const SHORT_VIEWPORT = { width: 320, height: 360 };

const MOCK_USER = {
  id: 'user-1',
  email: 'mobile.tester@example.com',
  name: 'Mobile Tester',
  role: 'user',
};

const MOCK_LISTINGS = [
  {
    id: 'listing-1',
    title: 'Vintage Bicycle',
    description: 'A well maintained vintage bicycle in great condition.',
    price: 120,
    category: 'sports',
    status: 'active',
    images: [],
    sellerId: 'user-2',
    createdAt: '2024-01-01T00:00:00.000Z',
  },
  {
    id: 'listing-2',
    title: 'Wooden Bookshelf',
    description: 'Solid wood bookshelf, five shelves.',
    price: 75,
    category: 'furniture',
    status: 'active',
    images: [],
    sellerId: 'user-3',
    createdAt: '2024-01-02T00:00:00.000Z',
  },
];

const MOCK_WALLET = {
  balance: 250.5,
  currency: 'USD',
  transactions: [
    {
      id: 'tx-1',
      type: 'credit',
      amount: 100,
      description: 'Top up',
      createdAt: '2024-01-03T00:00:00.000Z',
    },
  ],
};

async function mockApi(page: Page) {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_USER) })
  );

  await page.route('**/api/auth/login', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ token: 'mock-token', user: MOCK_USER }),
    })
  );

  await page.route('**/api/listings**', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: MOCK_LISTINGS, total: MOCK_LISTINGS.length }),
      });
    }
    return route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ ...MOCK_LISTINGS[0], id: 'listing-new' }),
    });
  });

  await page.route('**/api/listings/*/offers', (route) =>
    route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'offer-1', amount: 100, status: 'pending' }),
    })
  );

  await page.route('**/api/support/tickets', (route) =>
    route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({ id: 'ticket-1', status: 'open' }),
    })
  );

  await page.route('**/api/wallet**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_WALLET) })
  );

  await page.route('**/api/wallet/transfer', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...MOCK_WALLET, balance: 150.5 }),
    })
  );
}

/**
 * Simulates the virtual keyboard reducing the visual viewport height and
 * asserts that the focused element is not obscured.
 */
async function simulateVirtualKeyboard(page: Page, keyboardHeight: number) {
  await page.evaluate((kbHeight) => {
    const vv = window.visualViewport;
    if (vv) {
      Object.defineProperty(vv, 'height', {
        configurable: true,
        get: () => window.innerHeight - kbHeight,
      });
      Object.defineProperty(vv, 'offsetTop', {
        configurable: true,
        get: () => 0,
      });
      vv.dispatchEvent(new Event('resize'));
    }
    window.dispatchEvent(new Event('resize'));
  }, keyboardHeight);
}

async function expectFocusedElementNotObscured(page: Page, keyboardHeight: number) {
  const result = await page.evaluate((kbHeight) => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { ok: false, reason: 'no active element' };
    const rect = el.getBoundingClientRect();
    const visibleBottom = window.innerHeight - kbHeight;
    return {
      ok: rect.top >= 0 && rect.bottom <= visibleBottom,
      rect: { top: rect.top, bottom: rect.bottom },
      visibleBottom,
    };
  }, keyboardHeight);

  expect(result.ok, `Focused element obscured: ${JSON.stringify(result)}`).toBe(true);
}

async function expectControlReachable(page: Page, selector: string) {
  const control = page.locator(selector).first();
  await expect(control).toBeVisible();
  await control.scrollIntoViewIfNeeded();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  if (box && viewport) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
  }
  await expect(control).toBeEnabled();
}

test.describe('Mobile keyboard and viewport (#1234)', () => {
  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test.describe('320px width', () => {
    test.use({ viewport: MOBILE_VIEWPORT });

    test('listing creation form submit control remains reachable', async ({ page }) => {
      await page.goto('/listings/new');
      await page.waitForLoadState('networkidle');

      const titleInput = page.locator('[data-testid="listing-title-input"]').first();
      await expect(titleInput).toBeVisible();
      await titleInput.focus();
      await titleInput.fill('Mobile listing');

      await simulateVirtualKeyboard(page, 220);
      await titleInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 220);

      await expectControlReachable(page, '[data-testid="listing-submit-button"]');
    });

    test('offer form submit control remains reachable', async ({ page }) => {
      await page.goto('/listings/listing-1');
      await page.waitForLoadState('networkidle');

      const offerButton = page.locator('[data-testid="make-offer-button"]').first();
      if (await offerButton.isVisible().catch(() => false)) {
        await offerButton.click();
      }

      const amountInput = page.locator('[data-testid="offer-amount-input"]').first();
      await expect(amountInput).toBeVisible();
      await amountInput.focus();
      await amountInput.fill('100');

      await simulateVirtualKeyboard(page, 220);
      await amountInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 220);

      await expectControlReachable(page, '[data-testid="offer-submit-button"]');
    });

    test('support form submit control remains reachable', async ({ page }) => {
      await page.goto('/support');
      await page.waitForLoadState('networkidle');

      const subjectInput = page.locator('[data-testid="support-subject-input"]').first();
      await expect(subjectInput).toBeVisible();
      await subjectInput.focus();
      await subjectInput.fill('Help needed');

      const messageInput = page.locator('[data-testid="support-message-input"]').first();
      await messageInput.focus();
      await messageInput.fill('I cannot complete my purchase on mobile.');

      await simulateVirtualKeyboard(page, 220);
      await messageInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 220);

      await expectControlReachable(page, '[data-testid="support-submit-button"]');
    });

    test('wallet transfer form submit control remains reachable', async ({ page }) => {
      await page.goto('/wallet');
      await page.waitForLoadState('networkidle');

      const transferButton = page.locator('[data-testid="wallet-transfer-button"]').first();
      if (await transferButton.isVisible().catch(() => false)) {
        await transferButton.click();
      }

      const amountInput = page.locator('[data-testid="wallet-amount-input"]').first();
      await expect(amountInput).toBeVisible();
      await amountInput.focus();
      await amountInput.fill('25');

      await simulateVirtualKeyboard(page, 220);
      await amountInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 220);

      await expectControlReachable(page, '[data-testid="wallet-submit-button"]');
    });

    test('login form submit control remains reachable', async ({ page }) => {
      await page.goto('/login');
      await page.waitForLoadState('networkidle');

      const emailInput = page.locator('[data-testid="login-email-input"]').first();
      await expect(emailInput).toBeVisible();
      await emailInput.focus();
      await emailInput.fill(MOCK_USER.email);

      const passwordInput = page.locator('[data-testid="login-password-input"]').first();
      await passwordInput.focus();
      await passwordInput.fill('password123');

      await simulateVirtualKeyboard(page, 220);
      await passwordInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 220);

      await expectControlReachable(page, '[data-testid="login-submit-button"]');
    });
  });

  test.describe('Short mobile viewport', () => {
    test.use({ viewport: SHORT_VIEWPORT });

    test('listing form remains usable at short height', async ({ page }) => {
      await page.goto('/listings/new');
      await page.waitForLoadState('networkidle');

      const titleInput = page.locator('[data-testid="listing-title-input"]').first();
      await expect(titleInput).toBeVisible();
      await titleInput.focus();
      await titleInput.fill('Short viewport listing');

      await simulateVirtualKeyboard(page, 140);
      await titleInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 140);

      await expectControlReachable(page, '[data-testid="listing-submit-button"]');
    });

    test('login form remains usable at short height', async ({ page }) => {
      await page.goto('/login');
      await page.waitForLoadState('networkidle');

      const emailInput = page.locator('[data-testid="login-email-input"]').first();
      await expect(emailInput).toBeVisible();
      await emailInput.focus();
      await emailInput.fill(MOCK_USER.email);

      await simulateVirtualKeyboard(page, 140);
      await emailInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 140);

      await expectControlReachable(page, '[data-testid="login-submit-button"]');
    });

    test('support form remains usable at short height', async ({ page }) => {
      await page.goto('/support');
      await page.waitForLoadState('networkidle');

      const messageInput = page.locator('[data-testid="support-message-input"]').first();
      await expect(messageInput).toBeVisible();
      await messageInput.focus();
      await messageInput.fill('Short viewport support message');

      await simulateVirtualKeyboard(page, 140);
      await messageInput.scrollIntoViewIfNeeded();
      await expectFocusedElementNotObscured(page, 140);

      await expectControlReachable(page, '[data-testid="support-submit-button"]');
    });
  });

  test.describe('Modal scroll restoration', () => {
    test.use({ viewport: MOBILE_VIEWPORT });

    test('closing a modal restores the page scroll position', async ({ page }) => {
      await page.goto('/listings');
      await page.waitForLoadState('networkidle');

      // Scroll down so the page position is non-zero before opening the modal.
      await page.evaluate(() => window.scrollTo(0, 400));
      const scrollBefore = await page.evaluate(() => window.scrollY);
      expect(scrollBefore).toBeGreaterThan(0);

      const openModalButton = page.locator('[data-testid="open-modal-button"]').first();
      if (await openModalButton.isVisible().catch(() => false)) {
        await openModalButton.click();
      } else {
        // Fall back to opening a listing detail modal.
        await page.locator('[data-testid="listing-card"]').first().click();
      }

      const modal = page.locator('[data-testid="modal"]').first();
      await expect(modal).toBeVisible();

      const closeButton = page.locator('[data-testid="modal-close-button"]').first();
      await expect(closeButton).toBeVisible();
      await closeButton.click();

      await expect(modal).toBeHidden();

      const scrollAfter = await page.evaluate(() => window.scrollY);
      expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(5);
    });

    test('closing a modal restores scroll position at short height', async ({ page }) => {
      await page.setViewportSize(SHORT_VIEWPORT);
      await page.goto('/listings');
      await page.waitForLoadState('networkidle');

      await page.evaluate(() => window.scrollTo(0, 300));
      const scrollBefore = await page.evaluate(() => window.scrollY);
      expect(scrollBefore).toBeGreaterThan(0);

      const openModalButton = page.locator('[data-testid="open-modal-button"]').first();
      if (await openModalButton.isVisible().catch(() => false)) {
        await openModalButton.click();
      } else {
        await page.locator('[data-testid="listing-card"]').first().click();
      }

      const modal = page.locator('[data-testid="modal"]').first();
      await expect(modal).toBeVisible();

      const closeButton = page.locator('[data-testid="modal-close-button"]').first();
      await expect(closeButton).toBeVisible();
      await closeButton.click();

      await expect(modal).toBeHidden();

      const scrollAfter = await page.evaluate(() => window.scrollY);
      expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(5);
    });
  });
});