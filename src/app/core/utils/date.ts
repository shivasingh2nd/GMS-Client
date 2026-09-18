export function toIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

export function startOfLastMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() - 1, 1);
}

export function endOfLastMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 0);
}

const ISO_CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})/;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function fromParts(day: number, month: number, year: number): string {
  return `${pad2(day)}/${pad2(month)}/${year}`;
}

export function formatDisplayDate(
  value: string | Date | null | undefined,
  empty = '—',
): string {
  if (value == null || value === '') return empty;

  if (typeof value === 'string') {
    const match = ISO_CALENDAR_DATE.exec(value.trim());
    if (match) {
      const [, year, month, day] = match;
      return `${day}/${month}/${year}`;
    }
  }

  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return empty;
  return fromParts(date.getDate(), date.getMonth() + 1, date.getFullYear());
}
