import { cleanup, render, screen } from '@testing-library/react';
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
  it('marks only what exists as available', () => {
    render(<HomePage />);
    const phase = (title: string) => screen.getByRole('heading', { name: title }).closest('li')?.querySelector('.feature__phase')?.textContent;
    expect(phase('Search by HMO and time')).toBe('Available now');
    expect(phase('Use your HMO')).toBe('Available now');
    expect(phase('Book an appointment')).toBe('Available now');
    expect(phase('Join a clinic queue')).toBe('Ready for the app launch');
    expect(phase('Consult online')).toBe('Planned');
    cleanup();
  });
});
