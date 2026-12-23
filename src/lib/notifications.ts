/**
 * The signed-in person's own inbox. Title and body are the server's generic text (CLAUDE.md §18.3) and are
 * shown as they come. Held in component state only: nothing is stored in the browser.
 */
import type { components } from '@mediconnect/api-types';

export type Notification = components['schemas']['NotificationResource'];

/**
 * The website page a notification is about, or null. Only visits have one here: walk-ins, clinic status and
 * earnings have no page on the website, and neither has a doctor's side of a visit. A doctor gets the same
 * visit notices as the patient and the notice does not say which side it is, so a doctor account gets no
 * link rather than the patient's page and its actions for their own patient's visit. The same goes for clinic
 * staff, who hear about visits they proposed a new time for.
 */
export function notificationHref({ data }: Pick<Notification, 'data'>, seesOtherPeoplesVisits: boolean): string | null {
  const visit = data.appointment_id;
  // Identifiers go into a path, so nothing but letters, digits and hyphens.
  return !seesOtherPeoplesVisits && visit && /^[A-Za-z0-9-]{1,64}$/.test(visit) ? `/account/appointments/${visit}` : null;
}
