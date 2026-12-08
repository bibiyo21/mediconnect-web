'use client';

/** The open times: a date, then the times of each service and place. Used to book and to move a visit. */
import { SelectField } from '@/components/ui';
import { formatDate, formatTime } from '@/lib/appointments';
import type { AvailabilitySlot } from '@/lib/availability';

type Props = {
  slots: AvailabilitySlot[];
  /** The date the patient picked; the picker falls back to the chosen or first listed one. */
  date: string;
  selected: AvailabilitySlot | null;
  disabled: boolean;
  describe: (slot: AvailabilitySlot) => { service: string; place: string; fee: string | null };
  onDate: (date: string) => void;
  onChoose: (slotId: string) => void;
};

export function SlotPicker({ slots, date, selected, disabled, describe, onDate, onChoose }: Props) {
  const dates = [...new Set(slots.map((s) => s.local_date))];
  if (dates.length === 0) return null;
  const day = dates.includes(date) ? date : (selected?.local_date ?? dates[0]);
  const groups = new Map<string, AvailabilitySlot[]>();
  for (const s of slots.filter((x) => x.local_date === day)) {
    const key = `${s.doctor_service_id}|${s.clinic_location_id}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }

  return (
    <div className="booking">
      <SelectField label="Date" value={day} disabled={disabled} onChange={(e) => onDate(e.target.value)}>
        {dates.map((d) => <option key={d} value={d}>{formatDate(`${d}T00:00:00Z`, 'UTC')}</option>)}
      </SelectField>
      {[...groups].map(([key, times]) => {
        const info = describe(times[0]);
        return (
          <div key={key} role="group" aria-label={`${info.service} at ${info.place}`} className="directory-card">
            <h3>{info.service}</h3>
            <p className="muted">{info.place}</p>
            {info.fee ? <p>Listed fee: {info.fee}</p> : null}
            <ul className="slot-list">
              {times.map((s) => (
                <li key={s.slot_id}>
                  <button type="button" className="slot" disabled={disabled} aria-pressed={s.slot_id === selected?.slot_id} onClick={() => onChoose(s.slot_id)}>{formatTime(s.starts_at, s.timezone)}</button>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
