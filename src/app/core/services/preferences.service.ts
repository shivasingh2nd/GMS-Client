import { Injectable, signal } from '@angular/core';

const CONSUMER_DISTRIBUTOR_KEY = 'gms_default_consumer_distributor';
const BOOKING_DISTRIBUTOR_KEY = 'gms_default_booking_distributor';
const AMOUNT_KEY = 'gms_default_dac_amount';

function readStoredAmount(): number | null {
  const raw = localStorage.getItem(AMOUNT_KEY);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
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
