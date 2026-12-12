import { Injectable, computed, signal } from '@angular/core';

const CONSUMER_DISTRIBUTOR_KEY = 'gms_default_consumer_distributor';
const BOOKING_DISTRIBUTOR_KEY = 'gms_default_booking_distributor';
const AMOUNT_KEY = 'gms_default_dac_amount';
const INTERVAL_DAYS_KEY = 'gms_default_dac_interval_days';
const DAC_REPORT_COLUMNS_KEY = 'gms_dac_report_columns';

/** Built-in interval days used when the user has not saved their own default. */
export const DEFAULT_INTERVAL_DAYS = 27;

function readStoredColumns(): string[] | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(DAC_REPORT_COLUMNS_KEY) ?? 'null');
    return Array.isArray(parsed) && parsed.every((v) => typeof v === 'string') ? parsed : null;
  } catch {
    return null;
  }
}

function readStoredAmount(): number | null {
  const raw = localStorage.getItem(AMOUNT_KEY);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function readStoredIntervalDays(): number | null {
  const raw = localStorage.getItem(INTERVAL_DAYS_KEY);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : null;
}

@Injectable({ providedIn: 'root' })
export class PreferencesService {
  readonly defaultConsumerDistributorId = signal<string | null>(
    localStorage.getItem(CONSUMER_DISTRIBUTOR_KEY),
  );
  readonly defaultBookingDistributorId = signal<string | null>(
    localStorage.getItem(BOOKING_DISTRIBUTOR_KEY),
  );
  readonly defaultAmount = signal<number | null>(readStoredAmount());

  /** Interval days the user explicitly saved; null means none saved. */
  readonly savedIntervalDays = signal<number | null>(readStoredIntervalDays());

  /** Interval days every new DAC form starts with (saved value, else 27). */
  readonly defaultIntervalDays = computed(() => this.savedIntervalDays() ?? DEFAULT_INTERVAL_DAYS);

  /** Visible DAC report columns; null means "use the built-in defaults". */
  readonly dacReportColumns = signal<string[] | null>(readStoredColumns());

  setDacReportColumns(keys: string[]): void {
    try {
      localStorage.setItem(DAC_REPORT_COLUMNS_KEY, JSON.stringify(keys));
    } catch {
      // Storage full or blocked: keep the choice for this session only.
    }
    this.dacReportColumns.set(keys);
  }

  setDefaultConsumerDistributor(id: string | null): void {
    this.persist(CONSUMER_DISTRIBUTOR_KEY, id, this.defaultConsumerDistributorId);
  }

  setDefaultBookingDistributor(id: string | null): void {
    this.persist(BOOKING_DISTRIBUTOR_KEY, id, this.defaultBookingDistributorId);
  }

  setDefaultAmount(amount: number | null): void {
    if (amount != null && Number.isFinite(amount) && amount > 0) {
      localStorage.setItem(AMOUNT_KEY, String(amount));
      this.defaultAmount.set(amount);
      return;
    }
    localStorage.removeItem(AMOUNT_KEY);
    this.defaultAmount.set(null);
  }

  setDefaultIntervalDays(days: number | null): void {
    if (days != null && Number.isInteger(days) && days > 0) {
      localStorage.setItem(INTERVAL_DAYS_KEY, String(days));
      this.savedIntervalDays.set(days);
      return;
    }
    localStorage.removeItem(INTERVAL_DAYS_KEY);
    this.savedIntervalDays.set(null);
  }

  private persist(
    key: string,
    id: string | null,
    target: ReturnType<typeof signal<string | null>>,
  ): void {
    if (id) {
      localStorage.setItem(key, id);
    } else {
      localStorage.removeItem(key);
    }
    target.set(id);
  }
}
