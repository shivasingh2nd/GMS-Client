import { Component, computed, effect, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  FormsModule,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Checkbox } from 'primeng/checkbox';
import { DatePicker } from 'primeng/datepicker';
import { Dialog } from 'primeng/dialog';
import { InputNumber } from 'primeng/inputnumber';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { Tag } from 'primeng/tag';
import { Textarea } from 'primeng/textarea';
import { TableLazyLoadEvent, TableModule } from 'primeng/table';
import { lastValueFrom } from 'rxjs';
import { CreateDacPayload, Distributor, DueConsumer } from '../../../core/models/gms.models';
import { ConsumerService } from '../../../core/services/api/consumer.service';
import { DacService } from '../../../core/services/api/dac.service';
import { DistributorService } from '../../../core/services/api/distributor.service';
import { PreferencesService } from '../../../core/services/preferences.service';
import {
  DueConsumerFilters,
  injectMutation,
  injectQuery,
  injectQueryClient,
  invalidateAfter,
  queryKeys,
  STALE,
} from '../../../core/query';
import { apiErrorMessage } from '../../../core/utils/api-error';
import { distributorIdFromParty, distributorOptionLabel } from '../../../core/utils/distributor';
import { toastMissingRequired } from '../../../core/utils/form-validation';
import { toUpperAlpha, UppercaseInputDirective } from '../../../shared/uppercase-input.directive';
import { toIsoDate, formatDisplayDate } from '../../../core/utils/date';
import { downloadPdf, downloadXlsx, ExportTable } from '../../../core/utils/export-report';
import { distributorLabel } from '../../../core/utils/distributor';
import { QueryState } from '../../../shared/query-state/query-state';

const PAGE_SIZE = 50;
const DAC_NUMBER_LENGTH = 4;

/** DAC numbers are exactly 4 characters (surrounding spaces ignored). */
function dacNumberLength(control: AbstractControl<string>): ValidationErrors | null {
  const value = (control.value ?? '').trim();
  return !value || value.length === DAC_NUMBER_LENGTH ? null : { dacNumberLength: true };
}

@Component({
  selector: 'app-due-consumers-page',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    Button,
    Checkbox,
    DatePicker,
    Dialog,
    InputNumber,
    InputText,
    Select,
    Tag,
    TableModule,
    Textarea,
    QueryState,
    UppercaseInputDirective,
  ],
  templateUrl: './due-consumers-page.html',
  host: { '(window:focus)': 'syncToday()' },
})
export class DueConsumersPage {
  private readonly api = inject(ConsumerService);
  private readonly distributorsApi = inject(DistributorService);
  private readonly dacsApi = inject(DacService);
  private readonly prefs = inject(PreferencesService);
  private readonly fb = inject(FormBuilder);
  private readonly messages = inject(MessageService);
  private readonly queryClient = injectQueryClient();

  readonly pageSize = PAGE_SIZE;
  readonly formatDate = formatDisplayDate;
  readonly distributorLabel = distributorLabel;

  readonly distributorId = signal<string | null>(null);
  /** Hidden by default: never-booked consumers are most of the master list. */
  readonly showNeverBooked = signal(false);
  readonly page = signal(1);

  // Part of the query key, so the list refetches by itself when the day changes.
  private readonly today = signal(toIsoDate(new Date()));

  constructor() {
    // Adding a DAC can empty the last page; step back instead of showing "nobody is overdue".
    effect(() => {
      const total = this.dueQuery.data()?.total;
      if (total === undefined || this.dueQuery.isFetching()) return;
      const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
      if (this.page() > lastPage) this.page.set(lastPage);
    });
  }

  private readonly filters = computed<DueConsumerFilters>(() => ({
    today: this.today(),
    distributor: this.distributorId() || undefined,
    includeNeverBooked: this.showNeverBooked() || undefined,
    page: this.page(),
    limit: PAGE_SIZE,
  }));

  readonly distributorsQuery = injectQuery(() => ({
    queryKey: queryKeys.distributors.list(),
    queryFn: () => lastValueFrom(this.distributorsApi.list()),
    staleTime: STALE.distributors,
  }));

  readonly dueQuery = injectQuery(() => {
    const filters = this.filters();
    return {
      queryKey: queryKeys.consumers.due(filters),
      queryFn: () => lastValueFrom(this.api.listDue(filters)),
      staleTime: STALE.dueConsumers,
    };
  });

  readonly distributors = computed(() => this.distributorsQuery.data() ?? ([] as Distributor[]));
  readonly rows = computed(() => this.dueQuery.data()?.items ?? []);
  readonly totalRecords = computed(() => this.dueQuery.data()?.total ?? 0);
  readonly loading = computed(() => this.dueQuery.isPending() && !this.dueQuery.data());
  readonly loadError = computed(() => this.dueQuery.isError());

  // ---- DAC entry modal -------------------------------------------------
  readonly dacNumberLength = DAC_NUMBER_LENGTH;
  readonly paymentMethods = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Other'];
  readonly dacTarget = signal<DueConsumer | null>(null);

  readonly bookingOptions = computed(() =>
    this.distributors().map((row) => ({ _id: row._id, label: distributorOptionLabel(row) })),
  );

  readonly dacForm = this.fb.nonNullable.group({
    bookingDistributorId: ['', Validators.required],
    dacNumber: ['', [Validators.required, dacNumberLength]],
    dacDate: [new Date() as Date, Validators.required],
    amount: [null as number | null, Validators.required],
    paymentMethod: ['Cash', Validators.required],
    deliveryDone: [true],
    intervalDays: [this.prefs.defaultIntervalDays(), [Validators.required, Validators.min(1)]],
    remarks: [''],
  });

  readonly createMutation = injectMutation(() => ({
    mutationFn: (payload: CreateDacPayload) => lastValueFrom(this.dacsApi.create(payload)),
    onSuccess: async () => {
      // Clears the cached due list too, so this consumer drops off it.
      await invalidateAfter.dac(this.queryClient);
      this.dacTarget.set(null);
      this.messages.add({ severity: 'success', summary: 'DAC saved' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not save DAC',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly saving = computed(() => this.createMutation.isPending());

  openDac(row: DueConsumer): void {
    if (row.isBlocked) return;
    const ownDistributorId = distributorIdFromParty(row.distributor);
    const known = (id: string | null) =>
      !!id && this.distributors().some((d) => d._id === id) ? id : null;
    this.dacForm.reset({
      bookingDistributorId:
        known(this.prefs.defaultBookingDistributorId()) ?? known(ownDistributorId) ?? '',
      dacNumber: '',
      dacDate: new Date(),
      amount: this.prefs.defaultAmount(),
      paymentMethod: 'Cash',
      deliveryDone: true,
      intervalDays: this.prefs.defaultIntervalDays(),
      remarks: '',
    });
    this.dacTarget.set(row);
  }

  // Same saved defaults as the DAC entry page (shared PreferencesService).
  isDefaultBookingDistributor(id: string): boolean {
    return !!id && this.prefs.defaultBookingDistributorId() === id;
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
    const days = this.dacForm.controls.intervalDays.value;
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

  setDefaultBookingDistributor(): void {
    const id = this.dacForm.controls.bookingDistributorId.value;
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
    const amount = this.dacForm.controls.amount.value;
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

  closeDac(): void {
    this.dacTarget.set(null);
  }

  saveDac(): void {
    const target = this.dacTarget();
    const distributorId = distributorIdFromParty(target?.distributor);
    if (!target || !distributorId) return;
    if (this.dacForm.invalid) {
      this.dacForm.markAllAsTouched();
      if (this.dacForm.controls.dacNumber.hasError('dacNumberLength')) {
        this.messages.add({
          severity: 'warn',
          summary: 'Invalid DAC number',
          detail: `DAC number must be exactly ${DAC_NUMBER_LENGTH} characters`,
        });
      } else {
        toastMissingRequired(this.messages);
      }
      return;
    }
    const v = this.dacForm.getRawValue();
    this.createMutation.mutate({
      distributorId,
      bookingDistributorId: v.bookingDistributorId,
      consumerNumber: target.consumerNumber,
      dacNumber: toUpperAlpha(v.dacNumber.trim()),
      dacDate: toIsoDate(v.dacDate),
      amount: Number(v.amount),
      paymentMethod: v.paymentMethod,
      deliveryDone: v.deliveryDone,
      intervalDays: Number(v.intervalDays),
      remarks: v.remarks.trim() ? toUpperAlpha(v.remarks.trim()) : undefined,
    });
  }

  setDistributor(id: string | null): void {
    this.distributorId.set(id);
    this.page.set(1);
  }

  toggleNeverBooked(): void {
    this.showNeverBooked.update((v) => !v);
    this.page.set(1);
  }

  onLazyLoad(event: TableLazyLoadEvent): void {
    const rows = event.rows ?? PAGE_SIZE;
    this.page.set(Math.floor((event.first ?? 0) / rows) + 1);
  }

  /** A tab left open overnight must not keep measuring intervals against yesterday. */
  syncToday(): void {
    const now = toIsoDate(new Date());
    if (now !== this.today()) this.today.set(now);
  }

  refresh(): void {
    this.syncToday();
    this.dueQuery.refetch();
  }

  // ---- Export ------------------------------------------------------------
  readonly exporting = signal(false);

  async exportAs(kind: 'pdf' | 'xlsx'): Promise<void> {
    if (this.exporting() || this.totalRecords() === 0) return;
    // Open the print window now, while the click still counts as a user gesture.
    const printWindow = kind === 'pdf' ? window.open('', '_blank') : null;
    this.exporting.set(true);
    try {
      const shown = this.rows();
      const everything =
        shown.length >= this.totalRecords() && this.page() === 1
          ? shown
          : (await lastValueFrom(this.api.listDue({ ...this.filters(), page: 1, all: true })))
              .items;
      const table = this.buildExportTable(everything);
      if (kind === 'pdf') downloadPdf(table, printWindow);
      else await downloadXlsx(table);
    } catch (err) {
      printWindow?.close();
      this.messages.add({
        severity: 'error',
        summary: 'Export failed',
        detail: apiErrorMessage(err),
      });
    } finally {
      this.exporting.set(false);
    }
  }

  private buildExportTable(items: DueConsumer[]): ExportTable {
    const selected = this.distributors().find((d) => d._id === this.distributorId());
    const scope = selected ? distributorOptionLabel(selected) : 'All distributors';
    const notes = [
      `${items.length} consumers`,
      scope,
      `as on ${formatDisplayDate(this.today())}`,
      this.showNeverBooked() ? 'including consumers with no DACs' : '',
    ].filter(Boolean);
    return {
      title: 'Due Consumers',
      subtitle: notes.join(' · '),
      headers: ['Consumer no.', 'Name', 'Phone', 'Last DAC', 'Distributor'],
      rows: items.map((row) => [
        row.consumerNumber,
        row.name,
        row.phone || '',
        row.neverBooked ? 'Never booked' : formatDisplayDate(row.lastDacDate),
        distributorLabel(row.distributor),
      ]),
      filename: `due-consumers-${this.today()}`,
    };
  }
}
