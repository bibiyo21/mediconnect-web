// Booking fees increment 14: proposed times, discounts, money given back at the clinic and the payment acknowledgement.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppointmentList } from '@/components/patient/AppointmentList';
import { AppointmentView } from '@/components/patient/AppointmentView';
import { PaymentAcknowledgement } from '@/components/patient/PaymentAcknowledgement';
import { SessionProvider } from '@/lib/session';
import { anAccount, anAppointment, type Data, type Schema } from './contract';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), useSearchParams: () => new URLSearchParams() }));

type Detail = Data<'/appointments/{id}'>;
type Ack = Schema<'PaymentAcknowledgementResource'>;
type Proposal = NonNullable<Detail['reschedule_proposal']>;
type Reply = [number, object] | 'network' | 'hang';

const ok = <T = never,>(data: NoInfer<T>): Reply => [200, { success: true, data, meta: {}, message: null }];
const refuse = (status: number, code: string, message: string, reason_code?: string): Reply => [status, { success: false, code, message, errors: {}, reason_code }];
const php = (amount: number) => ({ amount, currency: 'PHP' });
const page = () => document.body.textContent ?? '';
const later = new Date(Date.now() + 5 * 86400_000).toISOString();
const earlier = '2026-01-05T01:00:00Z';

let routes: Record<string, Reply[]>;
let calls: string[];

beforeEach(() => {
  calls = [];
  replace.mockClear();
  routes = { 'GET /auth/me': [ok<Data<'/auth/me'>>(anAccount())] };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (path === '/sanctum/csrf-cookie') return new Response(null, { status: 204 });
    const route = `${init.method ?? 'GET'} ${path}`;
    calls.push(route);
    const queue = routes[route] ?? [refuse(404, 'NOT_FOUND', 'Not found.')];
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply === 'network') throw new TypeError('offline');
    if (reply === 'hang') return new Promise<Response>(() => {});
    return Response.json(reply[1], { status: reply[0] });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const view = async (over: Partial<Detail>, id = 'a1') => {
  routes[`GET /appointments/${id}`] = [ok<Detail>(anAppointment({ id, ...over }))];
  render(<SessionProvider><AppointmentView id={id} /></SessionProvider>);
  await screen.findByRole('heading', { name: 'Appointment MCTEST2345' });
};

describe('a proposed new time', () => {
  const NOT_RETURNED = 'If you accept and cancel later, ₱200.00 of the money you paid online is not returned.';
  const EVERYTHING = 'Now you can still cancel and get everything back.';
  const STILL_FREE = 'You can still cancel for free until the visit starts.';
  const proposed = async (proposal: Partial<Proposal>, over: Partial<Detail> = {}) =>
    view({
      status: 'CONFIRMED', allowed_actions: ['accept_reschedule', 'decline_reschedule', 'cancel'], paid_online: php(20000), due_online: php(0), due_at_clinic: php(45000),
      reschedule_proposal: { id: 'pr1', proposed_by: 'CLINIC', starts_at: later, ends_at: later, expires_at: later, free_cancel_until_if_accepted: earlier, ...proposal },
      ...over,
    });

  it.each([['the free-cancel time has passed', earlier], ['the fee is never returned', null]])('says what is not returned where %s', async (_, until) => {
    await proposed({ free_cancel_until_if_accepted: until, kept_if_accepted: php(20000) });
    expect(screen.getByText(NOT_RETURNED)).toBeTruthy();
    expect(screen.queryByText(EVERYTHING)).toBeNull();
  });

  it('adds that everything can still be returned on a visit the clinic had to change', async () => {
    await proposed({ kept_if_accepted: php(20000) }, { needs_rescheduling: true });
    expect(screen.getByText(NOT_RETURNED)).toBeTruthy();
    expect(screen.getByText(EVERYTHING)).toBeTruthy();
  });

  it('does not add it where cancelling is not offered', async () => {
    await proposed({ kept_if_accepted: php(20000) }, { needs_rescheduling: true, allowed_actions: ['accept_reschedule'] });
    expect(screen.queryByText(EVERYTHING)).toBeNull();
  });

  it('says only the free-cancel time while it is still ahead', async () => {
    await proposed({ free_cancel_until_if_accepted: later, kept_if_accepted: php(20000) }, { needs_rescheduling: true });
    expect(page()).toContain('If you accept, free cancellation applies until');
    expect(page()).not.toMatch(/is not returned|get everything back/);
  });

  it('says that cancelling stays free, and nothing against it, where nothing is kept', async () => {
    await proposed({ kept_if_accepted: php(0) });
    expect(screen.getByText(STILL_FREE)).toBeTruthy();
    expect(page()).not.toMatch(/cannot cancel for free|free cancellation applies/);
  });

  it('adds no sentence where the server sends no amount', async () => {
    await proposed({}, { needs_rescheduling: true });
    expect(page()).toContain('you cannot cancel for free');
    expect(page()).not.toMatch(/is not returned|get everything back|still cancel for free/);
  });
});

const desk = { id: 'd1', amount_collected: 80000, currency: 'PHP', method: 'CASH' as const, recorded_at: '2027-01-05T03:00:00Z' };
const givenBack = (id: string, amount: number, status: 'APPROVED' | 'REQUESTED' | 'REJECTED'): NonNullable<Detail['desk_refunds']>[number] => ({
  id, clinic_payment_id: 'd1', amount, currency: 'PHP', method: 'BANK_TRANSFER', reason: 'OVERCHARGED', status, requested_at: '2027-01-06T03:00:00Z', decided_at: status === 'REQUESTED' ? null : '2027-01-07T03:00:00Z',
});
const money: Partial<Detail> = {
  status: 'COMPLETED', paid_at_clinic: php(70000), returned_at_clinic: php(10000), discounted_at_clinic: php(20000), due_at_clinic: php(5000),
  desk_payments: [desk], desk_refunds: [givenBack('g1', 10000, 'APPROVED'), givenBack('g2', 500, 'REQUESTED'), givenBack('g3', 700, 'REJECTED')],
  lawful_discount: { id: 'x1', kind: 'SENIOR_CITIZEN', amount: 20000, currency: 'PHP', recorded_at: '2027-01-05T04:00:00Z' },
};

describe('discounts and money given back', () => {
  it('shows both amounts, the kind of discount and each approved refund on the visit', async () => {
    await view(money);
    expect(page()).toContain('Discount at the clinic₱200.00');
    expect(page()).toContain('Given back at the clinic₱100.00');
    expect(page()).toContain('Still to pay at the clinic₱50.00');
    expect(screen.getByText('Tue, Jan 5, 2027 · Senior citizen discount · ₱200.00')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Given back at the clinic' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Thu, Jan 7, 2027 · Bank transfer · ₱100.00']);
    expect(screen.getAllByText(/The clinic recorded these payments/)).toHaveLength(1);
  });

  it('names the discount for a person with disability', async () => {
    await view({ ...money, lawful_discount: { ...money.lawful_discount!, kind: 'PWD' } });
    expect(page()).toContain('PWD discount');
  });

  it('shows the amounts in the list, never the kind of discount', async () => {
    routes['GET /appointments'] = [ok<Data<'/appointments'>>([anAppointment(money)])];
    render(<SessionProvider><AppointmentList /></SessionProvider>);
    await screen.findByText('Discount at the clinic: ₱200.00');
    expect(screen.getByText('Given back at the clinic: ₱100.00')).toBeTruthy();
    expect(page()).not.toMatch(/senior|PWD|disabilit/i);
  });
});

describe('the button to the payment acknowledgement', () => {
  const button = () => screen.queryByRole('link', { name: 'Payment acknowledgement' });

  it.each<[string, Partial<Detail>]>([
    ['online', { status: 'CONFIRMED', paid_online: php(20000) }],
    ['at the clinic', { status: 'COMPLETED', paid_at_clinic: php(70000) }],
    ['and was given back', { status: 'COMPLETED', returned_at_clinic: php(70000) }],
    ['at the clinic for an HMO visit', { status: 'COMPLETED', payer_type: 'HMO', clinic_payment: { amount_collected: 65000, currency: 'PHP', recorded_at: earlier } }],
  ])('is offered where something was paid %s', async (_, over) => {
    await view(over);
    expect(button()?.getAttribute('href')).toBe('/account/appointments/a1/acknowledgement');
  });

  it('is offered where only the payment record shows that money was paid', async () => {
    routes['GET /appointments/a1/payment'] = [ok<Data<'/appointments/{id}/payment'>>({ id: 'pay1', payable_type: 'APPOINTMENT', payable_id: 'a1', method: 'GCASH', amount: php(65000), status: 'REFUNDED', paid_at: earlier, under_review: false, refund: null, can_start_payment: false, appointment_status: 'CANCELLED', cancel_requested: false, expires_at: earlier, next_action: null })];
    await view({ status: 'CANCELLED' });
    expect(await screen.findByRole('link', { name: 'Payment acknowledgement' })).toBeTruthy();
  });

  it('is not offered where nothing was paid', async () => {
    await view({ status: 'CONFIRMED', paid_online: php(0), due_online: php(20000), due_at_clinic: php(45000) });
    expect(button()).toBeNull();
  });

  it('is hidden after the server answered that there is none', async () => {
    render(<SessionProvider><PaymentAcknowledgement id="off" /></SessionProvider>);
    await screen.findByText('There is no payment acknowledgement to show for this visit.');
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();
    await view({ status: 'COMPLETED', paid_at_clinic: php(70000) }, 'off');
    expect(button()).toBeNull();
  });
});

const ack: Ack = {
  number: 'PA-TEST-0001', official_receipt: false, notice: 'This is an acknowledgement of payment. It is not an official receipt.', appointment_id: 'a1',
  clinic: { name: 'Test Clinic' }, location: { name: 'Makati' }, service: { name: 'Consultation' }, visit_starts_at: '2027-01-05T01:00:00Z', timezone: 'Asia/Manila', currency: 'PHP',
  payments: [{ channel: 'ONLINE', amount: 20000, method: 'GCASH', paid_at: '2027-01-02T01:00:00Z' }, { channel: 'CLINIC', amount: 80000, method: 'CASH', paid_at: '2027-01-05T03:00:00Z' }],
  discounts: [{ kind: 'PWD', amount: 20000, recorded_at: '2027-01-05T04:00:00Z' }],
  given_back: [{ channel: 'CLINIC', amount: 10000, method: 'BANK_TRANSFER', at: '2027-01-07T03:00:00Z' }],
  total_paid: 90000, total_discounted: 20000, total_given_back: 10000, due_at_clinic: 5000,
};
const ACK = 'GET /appointments/a1/payment-acknowledgement';
const open = () => render(<SessionProvider><PaymentAcknowledgement id="a1" /></SessionProvider>);
const linesOf = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map((li) => li.textContent);
const paragraphs = () => [...document.querySelectorAll('article > p')].map((p) => p.textContent);

describe('the payment acknowledgement', () => {
  it('says it is loading', async () => {
    routes[ACK] = ['hang'];
    open();
    expect((await screen.findByRole('status')).textContent).toBe('Loading the payment acknowledgement…');
  });

  it('shows what the server states, between its notice and the line about the official receipt', async () => {
    routes[ACK] = [ok<Ack>(ack)];
    open();
    await screen.findByText('PA-TEST-0001');
    expect(paragraphs()[0]).toBe(ack.notice);
    expect(paragraphs().at(-1)).toBe('Ask the clinic for an official receipt.');
    expect(document.querySelector('dl')!.textContent).toBe('NumberPA-TEST-0001ClinicTest ClinicLocationMakatiServiceConsultationVisit dateTue, Jan 5, 2027');
    expect(linesOf('Paid online')).toEqual(['Sat, Jan 2, 2027 · GCash · ₱200.00']);
    expect(linesOf('Paid at the clinic')).toEqual(['Tue, Jan 5, 2027 · Cash · ₱800.00']);
    expect(linesOf('Discount')).toEqual(['Tue, Jan 5, 2027 · ₱200.00']);
    expect(linesOf('Given back')).toEqual(['Thu, Jan 7, 2027 · Bank transfer · ₱100.00']);
    expect(page()).toContain('Total paid₱900.00');
    expect(page()).toContain('Still to pay at the clinic₱50.00');
    expect(page()).not.toMatch(/senior|PWD|disabilit/i);
    expect(page().match(/receipt|invoice/gi)).toHaveLength(2);
    const print = vi.fn();
    vi.stubGlobal('print', print);
    fireEvent.click(screen.getByRole('button', { name: 'Print' }));
    expect(print).toHaveBeenCalledOnce();
  });

  it('shows a zero total as an amount, leaves out empty parts and a rest of nothing', async () => {
    routes[ACK] = [ok<Ack>({ ...ack, clinic: null, location: null, service: null, discounts: [], given_back: [], payments: [{ channel: 'ONLINE', amount: 20000, method: null, paid_at: earlier }], total_paid: 0, due_at_clinic: null })];
    open();
    await screen.findByText('PA-TEST-0001');
    expect(page()).toContain('Total paid₱0.00');
    expect(linesOf('Paid online')).toEqual(['Mon, Jan 5, 2026 · ₱200.00']);
    expect(page()).not.toMatch(/Still to pay|Discount|Given back|Paid at the clinic|Free/);
  });

  it('says that nothing has been paid', async () => {
    routes[ACK] = [refuse(409, 'INVALID_STATE_TRANSITION', 'Nothing has been paid for this visit yet.', 'nothing_paid')];
    open();
    await screen.findByText('Nothing has been paid for this visit yet.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
    expect(screen.getByRole('link', { name: '← Back to the appointment' }).getAttribute('href')).toBe('/account/appointments/a1');
  });

  it.each<[string, Reply, string]>([
    ['offline', 'network', 'We could not reach MediConnect. Check your connection and try again.'],
    ['a server error', refuse(500, 'SERVER_ERROR', 'boom'), 'Something went wrong on our side. Please try again.'],
    ['a 404 that is not from the API', [404, { message: 'proxy' }], 'proxy'],
  ])('offers another try after %s', async (_, reply, text) => {
    routes[ACK] = [reply, ok<Ack>(ack)];
    open();
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('PA-TEST-0001');
    expect(calls.filter((c) => c === ACK)).toHaveLength(2);
  });
});
