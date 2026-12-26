import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { anAccount, anAppointment, type Data, type Schema } from '../tests/contract';

/** Booking fees increment 14: money given back, discounts, a proposed time and the payment acknowledgement. Mocked API, synthetic data. */
const VISIT = '01a1ed01-0000-7000-8000-0000000000a1';
const headers = { 'Access-Control-Allow-Origin': 'http://localhost:3000', 'Access-Control-Allow-Credentials': 'true' };
const php = (amount: number) => ({ amount, currency: 'PHP' });
const later = new Date(Date.now() + 5 * 86400_000).toISOString();

const visit: Partial<Data<'/appointments/{id}'>> = {
  id: VISIT, status: 'COMPLETED', paid_at_clinic: php(70000), returned_at_clinic: php(10000), discounted_at_clinic: php(20000), due_at_clinic: php(5000),
  desk_payments: [{ id: 'd1', amount_collected: 80000, currency: 'PHP', method: 'CASH', recorded_at: '2027-01-05T03:00:00Z' }],
  desk_refunds: [{ id: 'g1', clinic_payment_id: 'd1', amount: 10000, currency: 'PHP', method: 'BANK_TRANSFER', reason: 'OVERCHARGED', status: 'APPROVED', requested_at: '2027-01-06T03:00:00Z', decided_at: '2027-01-07T03:00:00Z' }],
  lawful_discount: { id: 'x1', kind: 'SENIOR_CITIZEN', amount: 20000, currency: 'PHP', recorded_at: '2027-01-05T04:00:00Z' },
};
const ack: Schema<'PaymentAcknowledgementResource'> = {
  number: 'PA-TEST-0001', official_receipt: false, notice: 'This is an acknowledgement of payment. It is not an official receipt.', appointment_id: VISIT,
  clinic: { name: 'Test Clinic' }, location: { name: 'Makati' }, service: { name: 'Consultation' }, visit_starts_at: '2027-01-05T01:00:00Z', timezone: 'Asia/Manila', currency: 'PHP',
  payments: [{ channel: 'CLINIC', amount: 80000, method: 'CASH', paid_at: '2027-01-05T03:00:00Z' }],
  discounts: [{ kind: 'SENIOR_CITIZEN', amount: 20000, recorded_at: '2027-01-05T04:00:00Z' }],
  given_back: [{ channel: 'CLINIC', amount: 10000, method: 'BANK_TRANSFER', at: '2027-01-07T03:00:00Z' }],
  total_paid: 70000, total_discounted: 20000, total_given_back: 10000, due_at_clinic: 5000,
};

type Answer = 'ok' | 'off' | 'nothing_paid' | 'error';

async function mockApi(page: Page, options: { visit?: Partial<Data<'/appointments/{id}'>>; ack?: Answer } = {}) {
  // Changed by a test between presses: the development server reads twice on a first load.
  const state = { ack: options.ack ?? 'ok' };
  await page.context().addCookies([{ name: 'XSRF-TOKEN', value: 'e2e-csrf-token', domain: 'localhost', path: '/' }]);
  await page.route(/\/sanctum\/csrf-cookie$/, (route) => route.fulfill({ status: 204, headers }));
  await page.route(/:3999\/api\/v1\//, async (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const ok = <T = never,>(data: NoInfer<T>) => route.fulfill({ headers, json: { success: true, data, meta: { unread_count: 0 }, message: null } });
    const fail = (status: number, code: string, message: string, reason_code?: string) => route.fulfill({ status, headers, json: { success: false, code, message, errors: {}, reason_code } });
    if (path === '/auth/me') return ok<Data<'/auth/me'>>(anAccount());
    if (path === `/appointments/${VISIT}`) return ok<Data<'/appointments/{id}'>>(anAppointment(options.visit ?? visit));
    if (path === `/appointments/${VISIT}/payment-acknowledgement`) {
      const answer = state.ack;
      if (answer === 'off') return fail(404, 'NOT_FOUND', 'Not found.');
      if (answer === 'nothing_paid') return fail(409, 'INVALID_STATE_TRANSITION', 'Nothing has been paid for this visit yet.', 'nothing_paid');
      if (answer === 'error') return fail(500, 'SERVER_ERROR', 'boom');
      return ok<Schema<'PaymentAcknowledgementResource'>>(ack);
    }
    return fail(404, 'NOT_FOUND', 'Not found.');
  });
  return state;
}

/** At the project's width and at 320 px: nothing scrolls sideways, and the axe scan passes. */
async function checkPage(page: Page) {
  const size = page.viewportSize()!;
  for (const width of [size.width, 320]) {
    await page.setViewportSize({ width, height: size.height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await page.setViewportSize(size);
}

test('money given back and a discount on the visit, then the acknowledgement by keyboard and on paper', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByRole('list', { name: 'Given back at the clinic' }).getByRole('listitem')).toHaveText(['Thu, Jan 7, 2027 · Bank transfer · ₱100.00']);
  await expect(page.getByText('Senior citizen discount')).toBeVisible();
  await checkPage(page);

  await page.getByRole('link', { name: 'Payment acknowledgement' }).focus();
  await page.keyboard.press('Enter');
  // The development server builds this page on its first visit.
  await expect(page.getByRole('heading', { level: 1, name: 'Payment acknowledgement' })).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveTitle(/^Payment acknowledgement/);
  await expect(page.getByText('PA-TEST-0001')).toBeVisible();
  await expect(page.getByText(ack.notice)).toBeVisible();
  await expect(page.getByText('Ask the clinic for an official receipt.')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/senior|PWD/i);
  await checkPage(page);

  await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
  await page.getByRole('button', { name: 'Print' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');

  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('PA-TEST-0001')).toBeVisible();
  for (const hidden of [page.getByRole('navigation'), page.getByRole('button'), page.getByRole('banner'), page.getByRole('contentinfo')]) await expect(hidden).toHaveCount(0);
});

test('where there is no acknowledgement the page says so without an error, and the button goes away', async ({ page }) => {
  await mockApi(page, { ack: 'off' });
  await page.goto(`/account/appointments/${VISIT}`);
  await page.getByRole('link', { name: 'Payment acknowledgement' }).click();
  await expect(page.getByText('There is no payment acknowledgement to show for this visit.')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('main [role="alert"]')).toHaveCount(0);
  await checkPage(page);
  await page.getByRole('link', { name: '← Back to the appointment' }).click();
  await expect(page.getByRole('heading', { name: 'Appointment MCTEST2345' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Payment acknowledgement' })).toHaveCount(0);
});

test('nothing paid, and another try after an error', async ({ page }) => {
  const state = await mockApi(page, { ack: 'nothing_paid' });
  await page.goto(`/account/appointments/${VISIT}/acknowledgement`);
  await expect(page.getByText('Nothing has been paid for this visit yet.')).toBeVisible();
  await checkPage(page);

  state.ack = 'error';
  await page.reload();
  await expect(page.locator('main [role="alert"]')).toHaveText('Something went wrong on our side. Please try again.');
  await checkPage(page);
  state.ack = 'ok';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('PA-TEST-0001')).toBeVisible();
});

test('a proposed time on a visit the clinic had to change says what is kept and what is not', async ({ page }) => {
  await mockApi(page, {
    visit: {
      id: VISIT, status: 'CONFIRMED', needs_rescheduling: true, allowed_actions: ['accept_reschedule', 'decline_reschedule', 'cancel'], paid_online: php(20000), due_online: php(0), due_at_clinic: php(45000),
      reschedule_proposal: { id: 'pr1', proposed_by: 'CLINIC', starts_at: later, ends_at: later, expires_at: later, free_cancel_until_if_accepted: null, kept_if_accepted: php(20000) },
    },
  });
  await page.goto(`/account/appointments/${VISIT}`);
  await expect(page.getByText('If you accept and cancel later, ₱200.00 of the money you paid online is not returned.')).toBeVisible();
  await expect(page.getByText('Now you can still cancel and get everything back.')).toBeVisible();
  await checkPage(page);
});
