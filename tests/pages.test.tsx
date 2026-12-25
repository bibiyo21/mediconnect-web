import { cleanup, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HomePage from '@/app/page';
import { BookingNotice } from '@/components/Directory';
import { BOOKING_STATUS } from '@/lib/directory';
import PrivacyPage from '@/app/privacy/page';
import { securityHeaders } from '../next.config';

describe('public site shell', () => {
  it('says plainly that a fee visit needs payment, which may not work yet, and never that it cannot be booked', () => {
    render(<HomePage />);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    const note = screen.getByRole('note').textContent ?? '';
    expect(note).toContain(BOOKING_STATUS);
    expect(note).toMatch(/confirmed only after you pay online/);
    expect(note).toMatch(/may not work yet/);
    expect(note).not.toMatch(/cannot be booked/);
  });

  it('uses the same booking statement on the directory pages', () => {
    render(<BookingNotice />);
    expect(screen.getByRole('note').textContent).toBe(BOOKING_STATUS);
  });

  it('marks legal pages as drafts pending legal review', () => {
    render(<PrivacyPage />);
    expect(screen.getByRole('note').textContent).toMatch(/after legal review/);
  });

  it('sends the security headers', () => {
    const keys = securityHeaders.map((h) => h.key);
    expect(keys).toEqual(expect.arrayContaining(['Strict-Transport-Security', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy']));
  });

  it('lets only this site ask for location ("near me", D-43); camera and microphone stay off', () => {
    const policy = securityHeaders.find((h) => h.key === 'Permissions-Policy')?.value;
    expect(policy).toBe('camera=(), microphone=(), geolocation=(self)');
  });
});

describe('home page features', () => {
  it('lists only what can be used today', () => {
    render(<HomePage />);
    const features = within(screen.getByRole('region', { name: 'What you can do today' }));
    expect(features.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Search by HMO and time', 'Book an appointment', 'Use your HMO', 'Care for your family']);
    expect(document.body.textContent).not.toMatch(/queue|walk-in|video|online consult|in person or online|coming|soon|planned|app launch/i);
    cleanup();
  });
});
