import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { startWith } from 'rxjs/operators';
import { lastValueFrom } from 'rxjs';
import { MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { DatePicker } from 'primeng/datepicker';
import { InputNumber } from 'primeng/inputnumber';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { Checkbox } from 'primeng/checkbox';
import { ConsumerService } from '../../../core/services/api/consumer.service';
import { DacService } from '../../../core/services/api/dac.service';
import { DistributorService } from '../../../core/services/api/distributor.service';
import { PreferencesService } from '../../../core/services/preferences.service';
import {
  injectMutation,
  injectQuery,
  injectQueryClient,
  invalidateAfter,
  queryKeys,
  STALE,
} from '../../../core/query';
import {
  Consumer,
  ConsumerLookupResult,
  CreateDacPayload,
  Dac,
  Distributor,
} from '../../../core/models/gms.models';
import { apiErrorMessage } from '../../../core/utils/api-error';
import { formatCurrency } from '../../../core/utils/account-balance';
import { formatDisplayDate, toIsoDate } from '../../../core/utils/date';
import {
  consumerDistributorLabel,
  distributorIdFromParty,
} from '../../../core/utils/distributor';
import { toastMissingRequired } from '../../../core/utils/form-validation';
import { HpPayConsumerFields } from '../../../core/utils/hp-pay-profile';
import { HpPayScreenshotUpload } from '../../../shared/hp-pay-screenshot-upload/hp-pay-screenshot-upload';
import { toUpperAlpha, UppercaseInputDirective } from '../../../shared/uppercase-input.directive';

type LookupState = 'idle' | 'found' | 'missing' | 'other';

interface DistributorOption {
  _id: string;
  name: string;
  label: string;
}

interface IncompleteConsumerFields {
  fatherName: boolean;
  phone: boolean;
  address: boolean;
}

@Component({
  selector: 'app-dac-entry',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    Button,
    DatePicker,
    InputNumber,
    InputText,
    Select,
    Textarea,
    Checkbox,
    HpPayScreenshotUpload,
    UppercaseInputDirective,
  ],
  templateUrl: './dac-entry.html',
  styleUrl: './dac-entry.css',
})
export class DacEntryPage {
  private readonly fb = inject(FormBuilder);
  private readonly distributorsApi = inject(DistributorService);
  private readonly consumersApi = inject(ConsumerService);
  private readonly dacsApi = inject(DacService);
  private readonly prefs = inject(PreferencesService);
  private readonly messages = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly queryClient = injectQueryClient();
  private defaultsApplied = false;

  readonly distributorsQuery = injectQuery(() => ({
    queryKey: queryKeys.distributors.list(),
    queryFn: () => lastValueFrom(this.distributorsApi.list()),
    staleTime: STALE.distributors,
  }));

  readonly recentDacsQuery = injectQuery(() => ({
    queryKey: queryKeys.dacs.list({ limit: 5 }),
    queryFn: () => lastValueFrom(this.dacsApi.list({ limit: 5 })),
    staleTime: STALE.dacs,
  }));

  readonly distributors = computed(() =>
    (this.distributorsQuery.data() ?? []).map((row) => this.toOption(row)),
  );
  readonly recentDacs = computed(() => this.recentDacsQuery.data() ?? []);
  readonly loadingRecent = computed(
    () => this.recentDacsQuery.isPending() && !this.recentDacsQuery.data(),
  );

  readonly lookupState = signal<LookupState>('idle');
  readonly lookupResult = signal<ConsumerLookupResult | null>(null);
  readonly lookingUp = signal(false);
  readonly intervalBlocked = signal(false);
  readonly otherMatches = signal<Consumer[]>([]);
  readonly selectedOtherMatchId = signal<string | null>(null);
  readonly incompleteConsumerFields = signal<IncompleteConsumerFields>({
    fatherName: false,
    phone: false,
    address: false,
  });
  /** Screenshot fields kept until lookup finishes so they are not wiped. */
  private readonly pendingHpPayFields = signal<HpPayConsumerFields | null>(null);

  readonly createMutation = injectMutation(() => ({
    mutationFn: (payload: CreateDacPayload) => lastValueFrom(this.dacsApi.create(payload)),
    onSuccess: async (res) => {
      await invalidateAfter.dac(this.queryClient);
      this.messages.add({
        severity: 'success',
        summary: 'DAC saved',
        detail: res.consumerCreated ? 'Consumer created and DAC booked' : 'DAC entry created',
      });
      this.resetAfterSuccess();
    },
    onError: (err: unknown) => {
      const httpErr = err as {
        status?: number;
        error?: {
          nextEligibleDate?: string;
          message?: string;
          requiresConsumerInfo?: boolean;
          consumerBlocked?: boolean;
          blockRemarks?: string;
        };
      };
      if (httpErr?.status === 409 && httpErr?.error?.consumerBlocked) {
        // Blocked from another device/tab since the lookup: reflect it here.
        this.setLookupBlockState(true, httpErr.error.blockRemarks);
        this.messages.add({
          severity: 'error',
          summary: 'Consumer blocked',
          detail: httpErr.error.message,
        });
        return;
      }
      if (httpErr?.status === 409 && httpErr?.error?.nextEligibleDate) {
        this.intervalBlocked.set(true);
        this.messages.add({
          severity: 'error',
          summary: 'Too early',
          detail: httpErr.error.message,
        });
        return;
      }
      if (httpErr?.error?.requiresConsumerInfo) {
        this.lookupState.set('missing');
        this.form.controls.consumerName.setValidators([Validators.required]);
        this.form.controls.consumerName.updateValueAndValidity();
      }
      this.toastError(err);
    },
  }));

  readonly unblockMutation = injectMutation(() => ({
    mutationFn: (id: string) => lastValueFrom(this.consumersApi.unblock(id)),
    onSuccess: async () => {
      this.setLookupBlockState(false);
      await invalidateAfter.consumer(this.queryClient);
      this.messages.add({ severity: 'success', summary: 'Consumer unblocked' });
    },
    onError: (err: unknown) => this.toastError(err),
  }));

  readonly submitting = computed(() => this.createMutation.isPending());

  /** Blocked consumers cannot get a DAC until unblocked from this page. */
  readonly consumerBlocked = computed(
    () => this.lookupState() === 'found' && this.lookupResult()?.consumer?.isBlocked === true,
  );

  readonly paymentMethods = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Other'];

  readonly hasIncompleteConsumerFields = computed(() => {
    const fields = this.incompleteConsumerFields();
    return fields.fatherName || fields.phone || fields.address;
  });

  readonly otherMatchOptions = computed(() =>
    this.otherMatches().map((row) => ({
      _id: row._id,
      label: `${row.consumerNumber} · ${row.name} · ${consumerDistributorLabel(row)}`,
      consumerNumber: row.consumerNumber,
      name: row.name,
      distributor: consumerDistributorLabel(row),
    })),
  );

  readonly selectedOtherMatch = computed(() => {
    const id = this.selectedOtherMatchId();
    return this.otherMatches().find((row) => row._id === id) ?? null;
  });

  readonly form = this.fb.nonNullable.group({
    distributorId: ['', Validators.required],
    bookingDistributorId: ['', Validators.required],
    consumerNumber: ['', Validators.required],
    consumerName: [''],
    fatherName: [''],
    phone: [''],
    address: [''],
    dacNumber: ['', Validators.required],
    dacDate: [new Date() as Date, Validators.required],
    amount: [this.prefs.defaultAmount(), Validators.required],
    paymentMethod: ['Cash', Validators.required],
    deliveryDone: [true],
    intervalDays: [this.prefs.defaultIntervalDays(), [Validators.required, Validators.min(1)]],
    remarks: [''],
  });

  private readonly dacDateValue = toSignal(
    this.form.controls.dacDate.valueChanges.pipe(
      startWith(this.form.controls.dacDate.value),
    ),
    { initialValue: this.form.controls.dacDate.value },
  );

  private readonly intervalValue = toSignal(
    this.form.controls.intervalDays.valueChanges.pipe(
      startWith(this.form.controls.intervalDays.value),
    ),
    { initialValue: this.form.controls.intervalDays.value },
  );

  /** Next refill date after this DAC (DAC date excluded from the interval span). */
  readonly projectedNextDate = computed(() => {
    const date = this.dacDateValue();
    const days = Number(this.intervalValue());
    if (!date || !Number.isFinite(days) || days < 1) return null;
    return this.addDaysExclusive(new Date(date), days);
  });

  constructor() {
    effect(() => {
      const options = this.distributors();
      if (!options.length || this.defaultsApplied) return;
      untracked(() => {
        this.defaultsApplied = true;
        const consumerDefault = this.prefs.defaultConsumerDistributorId();
        const bookingDefault = this.prefs.defaultBookingDistributorId();
        const firstId = options[0]?._id || '';

        const consumerId =
          (consumerDefault && options.some((o) => o._id === consumerDefault)
            ? consumerDefault
            : firstId) || '';
        const bookingId =
          (bookingDefault && options.some((o) => o._id === bookingDefault)
            ? bookingDefault
            : consumerId) || '';

        if (consumerId) this.form.controls.distributorId.setValue(consumerId);
        if (bookingId) this.form.controls.bookingDistributorId.setValue(bookingId);
      });
    });

    this.form.controls.distributorId.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.resetLookup();
        const pending = this.pendingHpPayFields();
        if (pending?.consumerNumber && this.form.controls.distributorId.value) {
          this.lookup();
        }
      });
    this.form.controls.consumerNumber.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (this.lookupState() !== 'idle') {
          this.resetLookup();
        }
      });
  }

  isDefaultConsumerDistributor(id: string): boolean {
    return this.prefs.defaultConsumerDistributorId() === id;
  }

  isDefaultBookingDistributor(id: string): boolean {
    return this.prefs.defaultBookingDistributorId() === id;
  }

  isDefaultAmount(amount: number | null): boolean {
    const stored = this.prefs.defaultAmount();
    return stored != null && amount != null && stored === amount;
  }

  isDefaultIntervalDays(days: number | null): boolean {
    const stored = this.prefs.savedIntervalDays();
    return stored != null && days != null && stored === days;
  }

  setDefaultIntervalDays(): void {
    const days = this.form.controls.intervalDays.value;
    if (days == null || !Number.isInteger(days) || days <= 0) {
      this.messages.add({
        severity: 'warn',
        summary: 'Enter interval days',
        detail: 'Type the interval days first, then save it as default.',
      });
      return;
    }
    if (this.isDefaultIntervalDays(days)) {
      this.prefs.setDefaultIntervalDays(null);
      this.messages.add({
        severity: 'success',
        summary: 'Default cleared',
        detail: `Interval days default reset to ${this.prefs.defaultIntervalDays()}`,
      });
      return;
    }
    this.prefs.setDefaultIntervalDays(days);
    this.messages.add({
      severity: 'success',
      summary: 'Default saved',
      detail: 'Interval days set as default',
    });
  }

  setDefaultConsumerDistributor(): void {
    const id = this.form.controls.distributorId.value;
    if (!id) return;
    if (this.isDefaultConsumerDistributor(id)) {
      this.prefs.setDefaultConsumerDistributor(null);
      this.messages.add({
        severity: 'success',
        summary: 'Default cleared',
        detail: 'Consumer distributor default removed',
      });
      return;
    }
    this.prefs.setDefaultConsumerDistributor(id);
    this.messages.add({
      severity: 'success',
      summary: 'Default saved',
      detail: 'Consumer distributor set as default',
    });
  }

  setDefaultBookingDistributor(): void {
    const id = this.form.controls.bookingDistributorId.value;
    if (!id) return;
    if (this.isDefaultBookingDistributor(id)) {
      this.prefs.setDefaultBookingDistributor(null);
      this.messages.add({
        severity: 'success',
        summary: 'Default cleared',
        detail: 'DAC booking distributor default removed',
      });
      return;
    }
    this.prefs.setDefaultBookingDistributor(id);
    this.messages.add({
      severity: 'success',
      summary: 'Default saved',
      detail: 'DAC booking distributor set as default',
    });
  }

  setDefaultAmount(): void {
    const amount = this.form.controls.amount.value;
    if (amount == null || !Number.isFinite(amount) || amount <= 0) {
      this.messages.add({
        severity: 'warn',
        summary: 'Enter an amount',
        detail: 'Type the amount first, then save it as default.',
      });
      return;
    }
    if (this.isDefaultAmount(amount)) {
      this.prefs.setDefaultAmount(null);
      this.messages.add({
        severity: 'success',
        summary: 'Default cleared',
        detail: 'DAC amount default removed',
      });
      return;
    }
    this.prefs.setDefaultAmount(amount);
    this.messages.add({
      severity: 'success',
      summary: 'Default saved',
      detail: 'DAC amount set as default',
    });
  }

  lookup(): void {
    const distributorId = this.form.controls.distributorId.value;
    const consumerNumber = toUpperAlpha(this.form.controls.consumerNumber.value.trim());

    if (!distributorId || !consumerNumber) {
      this.form.controls.distributorId.markAsTouched();
      this.form.controls.consumerNumber.markAsTouched();
      toastMissingRequired(this.messages);
      return;
    }

    if (this.form.controls.consumerNumber.value !== consumerNumber) {
      this.form.controls.consumerNumber.setValue(consumerNumber, { emitEvent: false });
    }

    this.lookingUp.set(true);
    void this.queryClient
      .fetchQuery({
        queryKey: queryKeys.consumers.lookup(distributorId, consumerNumber),
        queryFn: () => lastValueFrom(this.consumersApi.lookup(distributorId, consumerNumber)),
        staleTime: STALE.consumerLookup,
      })
      .then((result) => {
        this.lookingUp.set(false);
        this.lookupResult.set(result);
        this.form.patchValue({
          consumerName: '',
          fatherName: '',
          phone: '',
          address: '',
        });
        this.applyPendingHpPayFields();
        if (result.found && result.consumer) {
          this.otherMatches.set([]);
          this.selectedOtherMatchId.set(null);
          this.lookupState.set('found');
          this.form.controls.consumerName.clearValidators();
          this.setIncompleteConsumerFields(result.consumer);
          this.applyIntervalGate(result);
        } else if (result.otherMatches?.length) {
          this.otherMatches.set(result.otherMatches);
          this.selectedOtherMatchId.set(
            result.otherMatches.length === 1 ? result.otherMatches[0]._id : null,
          );
          this.lookupState.set('other');
          this.intervalBlocked.set(false);
          this.incompleteConsumerFields.set({
            fatherName: false,
            phone: false,
            address: false,
          });
          this.form.controls.consumerName.clearValidators();
        } else {
          this.otherMatches.set([]);
          this.selectedOtherMatchId.set(null);
          this.lookupState.set('missing');
          this.intervalBlocked.set(false);
          this.incompleteConsumerFields.set({
            fatherName: true,
            phone: true,
            address: true,
          });
          this.form.controls.consumerName.setValidators([Validators.required]);
        }
        this.form.controls.consumerName.updateValueAndValidity();
        queueMicrotask(() => {
          const el = document.getElementById(
            result.found
              ? this.hasIncompleteConsumerFields()
                ? this.firstIncompleteFieldId()
                : 'dacNumber'
              : result.otherMatches?.length
                ? result.otherMatches.length > 1
                  ? 'otherMatch'
                  : 'useExistingMatch'
                : 'consumerName',
          );
          el?.focus();
        });
      })
      .catch((err: unknown) => {
        this.lookingUp.set(false);
        this.toastError(err);
      });
  }

  submit(): void {
    if (this.lookupState() === 'idle' || this.lookupState() === 'other') {
      this.messages.add({
        severity: 'warn',
        summary: 'Lookup required',
        detail:
          this.lookupState() === 'other'
            ? 'Confirm whether this is an existing consumer or a new one'
            : 'Look up the consumer number before saving a DAC',
      });
      return;
    }

    if (this.consumerBlocked()) {
      this.messages.add({
        severity: 'error',
        summary: 'Consumer blocked',
        detail: 'Unblock this consumer before saving a DAC',
      });
      return;
    }

    if (this.intervalBlocked()) {
      this.messages.add({
        severity: 'error',
        summary: 'Interval not elapsed',
        detail: 'This consumer is not eligible for a new DAC yet',
      });
      return;
    }

    if (this.form.invalid) {
      this.form.markAllAsTouched();
      toastMissingRequired(this.messages);
      return;
    }

    const v = this.form.getRawValue();
    const consumerPayload = this.buildConsumerPayload(v);
    const payload = {
      distributorId: v.distributorId,
      bookingDistributorId: v.bookingDistributorId,
      consumerNumber: toUpperAlpha(v.consumerNumber.trim()),
      dacNumber: toUpperAlpha(v.dacNumber.trim()),
      dacDate: toIsoDate(v.dacDate),
      amount: Number(v.amount),
      paymentMethod: v.paymentMethod,
      deliveryDone: v.deliveryDone,
      intervalDays: Number(v.intervalDays),
      remarks: v.remarks.trim() ? toUpperAlpha(v.remarks.trim()) : undefined,
      ...(consumerPayload ? { consumer: consumerPayload } : {}),
    };

    this.createMutation.mutate(payload);
  }

  unblockConsumer(): void {
    const id = this.lookupResult()?.consumer?._id;
    if (id) this.unblockMutation.mutate(id);
  }

  private setLookupBlockState(blocked: boolean, remarks?: string): void {
    const current = this.lookupResult();
    if (!current?.consumer) return;
    this.lookupResult.set({
      ...current,
      consumer: {
        ...current.consumer,
        isBlocked: blocked,
        blockRemarks: blocked ? remarks || current.consumer.blockRemarks : undefined,
      },
    });
  }

  useExistingMatch(): void {
    const match = this.selectedOtherMatch();
    const distId = distributorIdFromParty(match?.distributor);
    if (!match || !distId) {
      this.messages.add({
        severity: 'warn',
        summary: 'Select consumer',
        detail: 'Choose which existing consumer this is',
      });
      return;
    }

    this.form.controls.distributorId.setValue(distId, { emitEvent: false });
    this.messages.add({
      severity: 'success',
      summary: 'Distributor switched',
      detail: 'Using the existing consumer on that distributor',
    });
    this.lookup();
  }

  proceedAsNewConsumer(): void {
    this.otherMatches.set([]);
    this.selectedOtherMatchId.set(null);
    this.lookupState.set('missing');
    this.intervalBlocked.set(false);
    this.incompleteConsumerFields.set({
      fatherName: true,
      phone: true,
      address: true,
    });
    this.form.controls.consumerName.setValidators([Validators.required]);
    this.form.controls.consumerName.updateValueAndValidity();
    queueMicrotask(() => document.getElementById('consumerName')?.focus());
  }

  otherMatchPhone(consumer: Consumer | null): string {
    return consumer?.phone?.trim() || 'No phone on record';
  }

  otherMatchFatherName(consumer: Consumer | null): string {
    return consumer?.fatherName?.trim() || 'No father name on record';
  }

  otherMatchAddress(consumer: Consumer | null): string {
    return consumer?.address?.trim() || 'No address on record';
  }

  otherMatchDistributor(consumer: Consumer | null): string {
    return consumer ? consumerDistributorLabel(consumer) : '—';
  }

  consumerSummary(consumer: Consumer | null): string {
    if (!consumer) return '';
    return [consumer.name, consumer.phone, consumer.address].filter(Boolean).join(' · ');
  }

  formatDate(value: string | Date | null): string {
    if (!value) return '—';
    return new Date(value).toLocaleDateString();
  }

  formatCalculatedDate(value: string | Date | null): string {
    return formatDisplayDate(value);
  }

  formatAmount(value: number): string {
    return formatCurrency(value);
  }

  consumerLabel(dac: Dac): string {
    if (typeof dac.consumer === 'object' && dac.consumer) {
      return `${dac.consumer.consumerNumber} · ${dac.consumer.name}`;
    }
    return '—';
  }

  onFormKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter') return;
    const target = event.target as HTMLElement | null;
    if (!target) return;
    if (target.tagName === 'TEXTAREA') return;
    if (target.closest('button, a, [role="button"]')) return;

    if (this.lookupState() === 'idle') {
      event.preventDefault();
      this.lookup();
      return;
    }

    if (target.getAttribute('formcontrolname') === 'consumerNumber') {
      event.preventDefault();
      this.lookup();
    }
  }

  private toOption(row: Distributor): DistributorOption {
    return {
      _id: row._id,
      name: row.name,
      label: row.company ? `${row.name} (${row.company})` : row.name,
    };
  }

  private applyIntervalGate(result: ConsumerLookupResult): void {
    if (!result.nextEligibleDate) {
      this.intervalBlocked.set(false);
      return;
    }
    const eligible = new Date(result.nextEligibleDate);
    eligible.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    this.intervalBlocked.set(today < eligible);
  }

  private resetLookup(): void {
    this.lookupState.set('idle');
    this.lookupResult.set(null);
    this.intervalBlocked.set(false);
    this.otherMatches.set([]);
    this.selectedOtherMatchId.set(null);
    this.incompleteConsumerFields.set({
      fatherName: false,
      phone: false,
      address: false,
    });
    this.form.controls.consumerName.clearValidators();
    this.form.controls.consumerName.updateValueAndValidity();
  }

  applyHpPayFields(fields: HpPayConsumerFields): void {
    this.pendingHpPayFields.set(fields);

    if (fields.consumerNumber) {
      this.form.controls.consumerNumber.setValue(toUpperAlpha(fields.consumerNumber));
    }

    const distributorId = this.form.controls.distributorId.value;
    if (!distributorId) {
      this.messages.add({
        severity: 'warn',
        summary: 'Select distributor',
        detail: 'Choose the consumer distributor, then look up to continue with screenshot data.',
      });
      return;
    }

    if (fields.consumerNumber) {
      this.lookup();
      return;
    }

    this.applyPendingHpPayFields();
  }

  private applyPendingHpPayFields(): void {
    const fields = this.pendingHpPayFields();
    if (!fields) return;

    this.form.patchValue({
      ...(fields.name ? { consumerName: toUpperAlpha(fields.name) } : {}),
      ...(fields.phone ? { phone: fields.phone } : {}),
      ...(fields.address ? { address: toUpperAlpha(fields.address) } : {}),
    });
    this.pendingHpPayFields.set(null);
  }

  private setIncompleteConsumerFields(consumer: Consumer): void {
    this.incompleteConsumerFields.set({
      fatherName: !consumer.fatherName?.trim(),
      phone: !consumer.phone?.trim(),
      address: !consumer.address?.trim(),
    });
  }

  private firstIncompleteFieldId(): string {
    const fields = this.incompleteConsumerFields();
    if (fields.fatherName) return 'fatherName';
    if (fields.phone) return 'phone';
    if (fields.address) return 'address';
    return 'dacNumber';
  }

  private buildConsumerPayload(v: {
    consumerName: string;
    fatherName: string;
    phone: string;
    address: string;
  }): CreateDacPayload['consumer'] | null {
    if (this.lookupState() === 'missing') {
      return {
        name: toUpperAlpha(v.consumerName.trim()),
        fatherName: v.fatherName.trim() ? toUpperAlpha(v.fatherName.trim()) : undefined,
        phone: v.phone.trim() || undefined,
        address: v.address.trim() ? toUpperAlpha(v.address.trim()) : undefined,
      };
    }

    if (this.lookupState() !== 'found' || !this.hasIncompleteConsumerFields()) {
      return null;
    }

    const incomplete = this.incompleteConsumerFields();
    const updates: NonNullable<CreateDacPayload['consumer']> = {};
    if (incomplete.fatherName && v.fatherName.trim()) {
      updates.fatherName = toUpperAlpha(v.fatherName.trim());
    }
    if (incomplete.phone && v.phone.trim()) {
      updates.phone = v.phone.trim();
    }
    if (incomplete.address && v.address.trim()) {
      updates.address = toUpperAlpha(v.address.trim());
    }
    return Object.keys(updates).length ? updates : null;
  }

  private resetAfterSuccess(): void {
    const distributorId = this.form.controls.distributorId.value;
    const bookingDistributorId = this.form.controls.bookingDistributorId.value;
    this.form.reset({
      distributorId,
      bookingDistributorId,
      consumerNumber: '',
      consumerName: '',
      fatherName: '',
      phone: '',
      address: '',
      dacNumber: '',
      dacDate: new Date(),
      amount: this.prefs.defaultAmount(),
      paymentMethod: 'Cash',
      deliveryDone: true,
      intervalDays: this.prefs.defaultIntervalDays(),
      remarks: '',
    });
    this.resetLookup();
    queueMicrotask(() => document.getElementById('consumerNumber')?.focus());
  }

  /** Interval days after DAC date, excluding the DAC date itself. */
  private addDaysExclusive(date: Date, days: number): Date {
    const result = new Date(date);
    result.setHours(0, 0, 0, 0);
    result.setDate(result.getDate() + days);
    return result;
  }

  private toastError(err: unknown): void {
    this.messages.add({
      severity: 'error',
      summary: 'Request failed',
      detail: apiErrorMessage(err, 'Something went wrong'),
    });
  }
}
