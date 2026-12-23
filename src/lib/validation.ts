/**
 * Client-side checks that mirror the backend rules (RegisterRequest, ContactRequest,
 * PhoneNumber, BirthDate) and the mobile app's messages. The server stays authoritative.
 */
const PH_MOBILE = /^(\+?63|0)?9\d{9}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Minimum age to hold an account (D-37). */
export const MINIMUM_ACCOUNT_AGE = 18;

/**
 * Client pacing between code requests (the resend button's countdown). Not the server's limit:
 * the server allows 5 codes per 15 minutes per destination and 5 requests per minute per identifier
 * (docs/authentication.md §3).
 */
export const RESEND_SECONDS = 60;

export type Errors = Record<string, string>;

/** Exactly one of `email` or `mobile`, as the API expects. */
export function contactBody(contact: string): { email: string } | { mobile: string } {
  const value = contact.trim();
  return EMAIL.test(value) ? { email: value } : { mobile: value.replace(/[\s\-.()]/g, '') };
}

export function contactError(contact: string): string | undefined {
  const value = contact.trim();
  if (!value) return 'Enter your email address or mobile number.';
  const body = contactBody(value);
  if ('mobile' in body && !PH_MOBILE.test(body.mobile)) return 'Enter a valid email address or Philippine mobile number (09XX XXX XXXX).';
  return undefined;
}

/** A Philippine mobile number, as the server's PhoneNumber rule takes it. */
export function mobileError(value: string): string | undefined {
  return PH_MOBILE.test(value.replace(/[\s\-.()]/g, '')) ? undefined : 'Enter a valid Philippine mobile number (09XX XXX XXXX).';
}

export function codeError(code: string): string | undefined {
  return /^\d{6}$/.test(code.trim()) ? undefined : 'Enter the 6-digit code.';
}

export function passwordError(password: string): string | undefined {
  if (password.length < 10) return 'Use at least 10 characters.';
  if (password.length > 128) return 'Use 128 characters or fewer.';
  if (!/[A-Za-z]/.test(password)) return 'Include at least one letter.';
  if (!/\d/.test(password)) return 'Include at least one number.';
  return undefined;
}

/** Today (YYYY-MM-DD) on the Manila calendar, which is how the server judges birth dates. */
export function manilaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function birthDateError(value: string, now: Date = new Date()): string | undefined {
  if (!value) return 'Enter your date of birth.';
  const parsed = new Date(`${value}T00:00:00Z`);
  const real = /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  if (!real || value <= '1900-01-01') return 'Enter a real date.';
  const [year, month, day] = manilaToday(now).split('-');
  // Date.UTC rolls 29 February over to 1 March, as the server's subYears does.
  const latest = new Date(Date.UTC(Number(year) - MINIMUM_ACCOUNT_AGE, Number(month) - 1, Number(day))).toISOString().slice(0, 10);
  if (value > latest) {
    return `You must be ${MINIMUM_ACCOUNT_AGE} or older to have an account. A parent or guardian can add a child as a dependent.`;
  }
  return undefined;
}

export interface Details {
  first_name: string;
  middle_name: string;
  last_name: string;
  date_of_birth: string;
  password: string;
  password_confirmation: string;
  accept: boolean;
}

export function detailsErrors(d: Details, now?: Date): Errors {
  const errors: Record<string, string | undefined> = {
    first_name: d.first_name.trim() ? undefined : 'Enter your first name.',
    last_name: d.last_name.trim() ? undefined : 'Enter your last name.',
    date_of_birth: birthDateError(d.date_of_birth, now),
    password: passwordError(d.password),
    password_confirmation: d.password === d.password_confirmation ? undefined : 'The passwords do not match.',
    accept: d.accept ? undefined : 'You need to accept the Terms of Use and Privacy Notice to continue.',
  };
  return Object.fromEntries(Object.entries(errors).filter((entry): entry is [string, string] => Boolean(entry[1])));
}
