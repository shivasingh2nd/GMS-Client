import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { ConfirmationService, MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { DatePicker } from 'primeng/datepicker';
import { Dialog } from 'primeng/dialog';
import { InputNumber } from 'primeng/inputnumber';
import { InputText } from 'primeng/inputtext';
import { MultiSelect } from 'primeng/multiselect';
import { Select } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { Tag } from 'primeng/tag';
import { Textarea } from 'primeng/textarea';
import { Checkbox } from 'primeng/checkbox';
import { lastValueFrom } from 'rxjs';
import { Consumer, Dac, UpdateDacPayload } from '../../../core/models/gms.models';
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
import { apiErrorMessage } from '../../../core/utils/api-error';
import {
  consumerDistributorLabel,
  dacBookingLabel,
  distributorOptionLabel,
} from '../../../core/utils/distributor';
import { formatDisplayDate, toIsoDate } from '../../../core/utils/date';
import { downloadCsv, downloadPdf } from '../../../core/utils/export-report';
import { toastMissingRequired } from '../../../core/utils/form-validation';
import { toUpperAlpha, UppercaseInputDirective } from '../../../shared/uppercase-input.directive';

const EDIT_CONSUMER_LIST = { page: 1, limit: 5000 };

type ReportColumnKey =
  | 'dacDate'
  | 'nextDate'
  | 'consumerNumber'
  | 'dacNumber'
  | 'name'
  | 'address'
  | 'phone'
  | 'consumerDistributor'
  | 'bookingDistributor'
  | 'payment'
  | 'amount'
  | 'status'
  | 'remarks';

interface ReportColumn {
  key: ReportColumnKey;
  label: string;
  /** Shown until the user picks their own set. */
  defaultVisible: boolean;
}

const REPORT_COLUMNS: ReportColumn[] = [
  { key: 'dacDate', label: 'DAC date', defaultVisible: true },
  { key: 'nextDate', label: 'Next date', defaultVisible: false },
  { key: 'consumerNumber', label: 'Consumer no.', defaultVisible: true },
  { key: 'dacNumber', label: 'DAC no.', defaultVisible: true },
  { key: 'name', label: 'Name', defaultVisible: true },
  { key: 'address', label: 'Address', defaultVisible: false },
  { key: 'phone', label: 'Phone', defaultVisible: true },
  { key: 'consumerDistributor', label: 'Consumer dist.', defaultVisible: true },
  { key: 'bookingDistributor', label: 'Booking dist.', defaultVisible: false },
  { key: 'payment', label: 'Payment', defaultVisible: true },
  { key: 'amount', label: 'Amount', defaultVisible: true },
  { key: 'status', label: 'Status', defaultVisible: true },
  { key: 'remarks', label: 'Remarks', defaultVisible: false },
];
const DEFAULT_COLUMN_KEYS = REPORT_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key);

@Component({
  selector: 'app-dac-report',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    Button,
    DatePicker,
    Dialog,
    InputNumber,
    InputText,
    MultiSelect,
    Select,
    TableModule,
    Tag,
    Textarea,
    Checkbox,
    UppercaseInputDirective,
  ],
  templateUrl: './dac-report.html',
})
export class DacReportPage {
  private readonly dacsApi = inject(DacService);
  private readonly consumersApi = inject(ConsumerService);
  private readonly distributorsApi = inject(DistributorService);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);
  private readonly messages = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly queryClient = injectQueryClient();
  private readonly prefs = inject(PreferencesService);

  readonly dialogVisible = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly editingConsumer = signal<Consumer | null>(null);

  readonly paymentMethods = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Other'];

  fromDate: Date = this.startOfToday();
  toDate: Date = this.startOfToday();
  distributorId: string | null = null;
  consumerDistributorId: string | null = null;
  consumerNumberFilter = '';
  consumerNameFilter = '';

  private readonly fromFilter = signal('');
  private readonly toFilter = signal('');
  private readonly distributorFilter = signal<string | undefined>(undefined);
  private readonly consumerDistributorFilter = signal<string | undefined>(undefined);
  private readonly consumerNumberQueryFilter = signal<string | undefined>(undefined);
  private readonly consumerNameQueryFilter = signal<string | undefined>(undefined);
  private readonly searched = signal(false);

  readonly distributorsQuery = injectQuery(() => ({
    queryKey: queryKeys.distributors.list(),
    queryFn: () => lastValueFrom(this.distributorsApi.list()),
    staleTime: STALE.distributors,
  }));

  readonly consumersQuery = injectQuery(() => ({
    queryKey: queryKeys.consumers.list(EDIT_CONSUMER_LIST),
    queryFn: () => lastValueFrom(this.consumersApi.list(EDIT_CONSUMER_LIST)),
    staleTime: STALE.consumers,
    enabled: this.dialogVisible(),
  }));

  readonly dacsQuery = injectQuery(() => {
    const filters = {
      from: this.fromFilter(),
      to: this.toFilter(),
      distributor: this.distributorFilter(),
      consumerDistributor: this.consumerDistributorFilter(),
      consumerNumber: this.consumerNumberQueryFilter(),
      consumerName: this.consumerNameQueryFilter(),
    };
    return {
      queryKey: queryKeys.dacs.list(filters),
      queryFn: () => lastValueFrom(this.dacsApi.list(filters)),
      staleTime: STALE.dacs,
      enabled: this.searched(),
    };
  });

  readonly distributorOptions = computed(() =>
    (this.distributorsQuery.data() ?? []).map((row) => ({
      _id: row._id,
      label: distributorOptionLabel(row),
    })),
  );
  readonly consumerOptions = computed(() => {
    const items = [...(this.consumersQuery.data()?.items ?? [])];
    const current = this.editingConsumer();
    if (current && !items.some((row) => row._id === current._id)) {
      items.unshift(current);
    }
    return items.map((row) => ({
      _id: row._id,
      label: `${row.consumerNumber} · ${row.name} · ${consumerDistributorLabel(row)}`,
      consumerNumber: row.consumerNumber,
      name: row.name,
      distributor: consumerDistributorLabel(row),
      isDeleted: row.isDeleted === true,
    }));
  });
  /** Saved choice (unknown keys dropped), else the defaults. */
  readonly visibleColumns = computed<ReportColumnKey[]>(() => {
    const saved = this.prefs.dacReportColumns();
    if (!saved) return DEFAULT_COLUMN_KEYS;
    const known = new Set<string>(REPORT_COLUMNS.map((c) => c.key));
    return saved.filter((key): key is ReportColumnKey => known.has(key));
  });
  /** The last visible column is locked so the table can never end up empty. */
  readonly columnOptions = computed(() => {
    const visible = this.visibleColumns();
    return REPORT_COLUMNS.map(({ key, label }) => ({
      key,
      label,
      disabled: visible.length === 1 && visible[0] === key,
    }));
  });
  readonly columnsCustomized = computed(() => {
    const visible = new Set<string>(this.visibleColumns());
    return (
      visible.size !== DEFAULT_COLUMN_KEYS.length ||
      DEFAULT_COLUMN_KEYS.some((key) => !visible.has(key))
    );
  });
  readonly columnCount = computed(() => this.visibleColumns().length + 1); // + actions
  readonly rows = computed(() => this.dacsQuery.data() ?? []);
  readonly loading = computed(
    () => this.searched() && this.dacsQuery.isPending() && !this.dacsQuery.data(),
  );

  readonly form = this.fb.nonNullable.group({
    consumerId: ['', Validators.required],
    bookingDistributorId: ['', Validators.required],
    dacNumber: ['', Validators.required],
    dacDate: [new Date() as Date, Validators.required],
    amount: [null as number | null, Validators.required],
    paymentMethod: ['Cash', Validators.required],
    deliveryDone: [false],
    intervalDays: [this.prefs.defaultIntervalDays(), [Validators.required, Validators.min(1)]],
    remarks: [''],
  });

  readonly updateMutation = injectMutation(() => ({
    mutationFn: (input: { id: string; payload: UpdateDacPayload }) =>
      lastValueFrom(this.dacsApi.update(input.id, input.payload)),
    onSuccess: async () => {
      await invalidateAfter.dac(this.queryClient);
      this.dialogVisible.set(false);
      this.messages.add({ severity: 'success', summary: 'DAC updated' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not update DAC',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly deleteMutation = injectMutation(() => ({
    mutationFn: (id: string) => lastValueFrom(this.dacsApi.remove(id)),
    onSuccess: async () => {
      await invalidateAfter.dac(this.queryClient);
      this.messages.add({ severity: 'success', summary: 'DAC deleted' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not delete DAC',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly saving = computed(() => this.updateMutation.isPending());

  readonly totalAmount = computed(() =>
    this.rows().reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  );

  readonly deliveredCount = computed(
    () => this.rows().filter((row) => row.deliveryDone).length,
  );

  constructor() {
    const qp = this.route.snapshot.queryParamMap;
    const bookingDistributor = qp.get('distributor');
    const consumerDistributor = qp.get('consumerDistributor');
    const consumerNumber = qp.get('consumerNumber');
    const consumerName = qp.get('consumerName');
    if (bookingDistributor) this.distributorId = bookingDistributor;
    if (consumerDistributor) this.consumerDistributorId = consumerDistributor;
    if (consumerNumber) this.consumerNumberFilter = consumerNumber;
    if (consumerName) this.consumerNameFilter = consumerName;
    this.search();
  }

  isVisible(key: ReportColumnKey): boolean {
    return this.visibleColumns().includes(key);
  }

  setVisibleColumns(keys: ReportColumnKey[]): void {
    this.prefs.setDacReportColumns(keys);
  }

  showAllColumns(): void {
    this.prefs.setDacReportColumns(REPORT_COLUMNS.map((c) => c.key));
  }

  resetColumns(): void {
    this.prefs.setDacReportColumns([...DEFAULT_COLUMN_KEYS]);
  }

  search(): void {
    if (!this.fromDate || !this.toDate) {
      this.messages.add({
        severity: 'warn',
        summary: 'Date range required',
        detail: 'Choose both from and to dates',
      });
      return;
    }

    if (this.startOfLocal(this.fromDate) > this.startOfLocal(this.toDate)) {
      this.messages.add({
        severity: 'warn',
        summary: 'Invalid range',
        detail: 'From date cannot be after to date',
      });
      return;
    }

    this.fromFilter.set(toIsoDate(this.fromDate));
    this.toFilter.set(toIsoDate(this.toDate));
    this.distributorFilter.set(this.distributorId || undefined);
    this.consumerDistributorFilter.set(this.consumerDistributorId || undefined);
    this.consumerNumberQueryFilter.set(this.consumerNumberFilter.trim() || undefined);
    this.consumerNameQueryFilter.set(this.consumerNameFilter.trim() || undefined);
    this.searched.set(true);
  }

  resetToday(): void {
    this.fromDate = this.startOfToday();
    this.toDate = this.startOfToday();
    this.distributorId = null;
    this.consumerDistributorId = null;
    this.consumerNumberFilter = '';
    this.consumerNameFilter = '';
    this.search();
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

  openEdit(row: Dac): void {
    this.editingId.set(row._id);
    this.editingConsumer.set(
      typeof row.consumer === 'object' && row.consumer ? row.consumer : null,
    );
    this.form.reset({
      consumerId: this.consumerId(row),
      bookingDistributorId: this.bookingDistributorId(row),
      dacNumber: row.dacNumber,
      dacDate: new Date(row.dacDate),
      amount: row.amount,
      paymentMethod: row.paymentMethod,
      deliveryDone: row.deliveryDone,
      intervalDays: row.intervalDays,
      remarks: row.remarks || '',
    });
    this.dialogVisible.set(true);
  }

  confirmDelete(row: Dac): void {
    this.confirm.confirm({
      header: 'Delete DAC?',
      message: `DAC “${row.dacNumber}” for ${this.consumerLabel(row)} will be hidden from reports.`,
      icon: 'pi pi-trash',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      acceptIcon: 'pi pi-trash',
      accept: () => this.deleteMutation.mutate(row._id),
    });
  }

  save(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      toastMissingRequired(this.messages);
      return;
    }
    if (this.isSelectedConsumerDeleted()) {
      this.messages.add({
        severity: 'warn',
        summary: 'Consumer deleted',
        detail: 'Select another consumer before saving',
      });
      return;
    }
    const id = this.editingId();
    if (!id) return;

    const v = this.form.getRawValue();
    this.updateMutation.mutate({
      id,
      payload: {
        consumerId: v.consumerId,
        bookingDistributorId: v.bookingDistributorId,
        dacNumber: toUpperAlpha(v.dacNumber.trim()),
        dacDate: toIsoDate(v.dacDate),
        amount: Number(v.amount),
        paymentMethod: v.paymentMethod,
        deliveryDone: v.deliveryDone,
        intervalDays: Number(v.intervalDays),
        remarks: v.remarks.trim() ? toUpperAlpha(v.remarks.trim()) : undefined,
      },
    });
  }

  nextDate(row: Dac): Date | null {
    if (!row?.dacDate || !row?.intervalDays) return null;
    const date = new Date(row.dacDate);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() + Number(row.intervalDays));
    return date;
  }

  consumerId(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer
      ? row.consumer._id
      : String(row.consumer);
  }

  consumerLabel(row: Dac): string {
    if (typeof row.consumer === 'object' && row.consumer) {
      return `${row.consumer.consumerNumber} · ${row.consumer.name}`;
    }
    return '—';
  }

  consumerNumber(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer
      ? row.consumer.consumerNumber
      : '—';
  }

  consumerPhone(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer ? row.consumer.phone?.trim() || '' : '';
  }

  consumerAddress(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer
      ? row.consumer.address?.trim() || ''
      : '';
  }

  consumerName(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer ? row.consumer.name : '—';
  }

  consumerDistributor(row: Dac): string {
    return typeof row.consumer === 'object' && row.consumer
      ? consumerDistributorLabel(row.consumer)
      : '—';
  }

  isSelectedConsumerDeleted(): boolean {
    const id = this.form.controls.consumerId.value;
    return this.consumerOptions().some((row) => row._id === id && row.isDeleted);
  }

  isConsumerDeleted(row: Dac): boolean {
    return typeof row.consumer === 'object' && row.consumer?.isDeleted === true;
  }

  distributorLabel(row: Dac): string {
    return dacBookingLabel(row);
  }

  bookingDistributorId(row: Dac): string {
    return typeof row.bookingInDistributor === 'object' && row.bookingInDistributor
      ? row.bookingInDistributor._id
      : String(row.bookingInDistributor);
  }

  formatDate(value: string | Date | null): string {
    return formatDisplayDate(value);
  }

  formatAmount(value: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      maximumFractionDigits: 0,
    }).format(value || 0);
  }

  exportCsv(): void {
    const table = this.buildExportTable();
    if (!table) return;
    downloadCsv(table);
  }

  exportPdf(): void {
    const table = this.buildExportTable();
    if (!table) return;
    downloadPdf(table);
  }

  private buildExportTable() {
    const rows = this.rows();
    if (!rows.length) {
      this.messages.add({
        severity: 'warn',
        summary: 'Nothing to export',
        detail: 'Apply filters to load DAC rows first.',
      });
      return null;
    }

    const from = this.fromFilter() || toIsoDate(this.fromDate);
    const to = this.toFilter() || toIsoDate(this.toDate);

    const cells: Record<ReportColumnKey, (row: Dac) => string | number> = {
      dacDate: (row) => this.formatDate(row.dacDate),
      nextDate: (row) => this.formatDate(this.nextDate(row)),
      consumerNumber: (row) => this.consumerNumber(row),
      dacNumber: (row) => row.dacNumber,
      name: (row) => this.consumerName(row),
      address: (row) => this.consumerAddress(row),
      phone: (row) => this.consumerPhone(row),
      consumerDistributor: (row) => this.consumerDistributor(row),
      bookingDistributor: (row) => this.distributorLabel(row),
      payment: (row) => row.paymentMethod,
      amount: (row) => row.amount,
      status: (row) => (row.deliveryDone ? 'Delivered' : 'Pending'),
      remarks: (row) => row.remarks || '',
    };
    // Exports mirror the columns currently shown, in table order.
    const shown = REPORT_COLUMNS.filter((c) => this.isVisible(c.key));

    return {
      title: 'DAC Report',
      subtitle: `${formatDisplayDate(from)} to ${formatDisplayDate(to)} · ${rows.length} DACs · Total ${this.formatAmount(this.totalAmount())}`,
      headers: shown.map((c) => c.label),
      rows: rows.map((row) => shown.map((c) => cells[c.key](row))),
      filename: `dac-report-${from}-${to}`,
    };
  }

  private startOfToday(): Date {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  private startOfLocal(date: Date): Date {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }
}
