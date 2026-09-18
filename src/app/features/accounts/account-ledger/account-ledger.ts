import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ConfirmationService, MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { DatePicker } from 'primeng/datepicker';
import { Dialog } from 'primeng/dialog';
import { InputNumber } from 'primeng/inputnumber';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { lastValueFrom } from 'rxjs';
import {
  AccountEntry,
  AccountEntryType,
  LedgerPurchase,
  PurchaseItem,
} from '../../../core/models/gms.models';
import { AccountEntryService } from '../../../core/services/api/account-entry.service';
import { AccountReportService } from '../../../core/services/api/account-report.service';
import { PartyService } from '../../../core/services/api/party.service';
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
  entryTypeLabel,
  formatAccountBalance,
  formatCurrency,
  isPurchaseLinkedSource,
} from '../../../core/utils/account-balance';
import { downloadCsv, downloadPdf, ExportCell } from '../../../core/utils/export-report';
import {
  endOfLastMonth,
  endOfMonth,
  formatDisplayDate,
  startOfLastMonth,
  startOfMonth,
  toIsoDate,
} from '../../../core/utils/date';
import { toastMissingRequired } from '../../../core/utils/form-validation';
import { toUpperAlpha, UppercaseInputDirective } from '../../../shared/uppercase-input.directive';

interface LedgerDisplayRow {
  entry: AccountEntry;
  isFirst: boolean;
  itemName: string;
  unit: string;
  qty: number | null;
  rate: number | null;
}

@Component({
  selector: 'app-account-ledger',
  imports: [
    FormsModule,
    ReactiveFormsModule,
    RouterLink,
    Button,
    DatePicker,
    Dialog,
    InputNumber,
    InputText,
    Select,
    TableModule,
    UppercaseInputDirective,
  ],
  templateUrl: './account-ledger.html',
})
export class AccountLedgerPage {
  private readonly reportApi = inject(AccountReportService);
  private readonly entriesApi = inject(AccountEntryService);
  private readonly partiesApi = inject(PartyService);
  private readonly fb = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly messages = inject(MessageService);
  private readonly confirm = inject(ConfirmationService);
  private readonly queryClient = injectQueryClient();
  private partiesInitialized = false;

  readonly editDialogVisible = signal(false);
  readonly editingEntryId = signal<string | null>(null);

  selectedPartyId: string | null = null;
  fromDate: Date = startOfMonth(new Date());
  toDate: Date = endOfMonth(new Date());

  private readonly partyFilter = signal<string | null>(null);
  private readonly fromFilter = signal(toIsoDate(this.fromDate));
  private readonly toFilter = signal(toIsoDate(this.toDate));
  private readonly loadRequested = signal(false);

  readonly editForm = this.fb.nonNullable.group({
    type: ['debit' as AccountEntryType, Validators.required],
    date: [new Date() as Date, Validators.required],
    amount: [null as number | null, Validators.required],
    particular: [''],
  });

  readonly partiesQuery = injectQuery(() => ({
    queryKey: queryKeys.parties.list(),
    queryFn: () => lastValueFrom(this.partiesApi.list()),
    staleTime: STALE.parties,
  }));

  readonly ledgerQuery = injectQuery(() => {
    const party = this.partyFilter();
    const from = this.fromFilter();
    const to = this.toFilter();
    return {
      queryKey: queryKeys.accounts.ledger({
        party: party ?? '',
        from,
        to,
      }),
      queryFn: () =>
        lastValueFrom(
          this.reportApi.ledger({
            party: party!,
            from,
            to,
          }),
        ),
      staleTime: STALE.ledger,
      enabled: !!party && this.loadRequested(),
    };
  });

  readonly parties = computed(() => this.partiesQuery.data() ?? []);
  readonly ledger = computed(() => this.ledgerQuery.data() ?? null);
  readonly loading = computed(
    () =>
      this.loadRequested() &&
      !!this.partyFilter() &&
      this.ledgerQuery.isPending() &&
      !this.ledgerQuery.data(),
  );

  readonly updateEntryMutation = injectMutation(() => ({
    mutationFn: (input: {
      id: string;
      payload: {
        type: AccountEntryType;
        date: string;
        amount: number;
        particular?: string;
      };
    }) => lastValueFrom(this.entriesApi.update(input.id, input.payload)),
    onSuccess: async () => {
      await invalidateAfter.accountEntry(this.queryClient);
      this.editDialogVisible.set(false);
      this.messages.add({ severity: 'success', summary: 'Entry updated' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not update entry',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly deleteEntryMutation = injectMutation(() => ({
    mutationFn: (id: string) => lastValueFrom(this.entriesApi.remove(id)),
    onSuccess: async () => {
      await invalidateAfter.accountEntry(this.queryClient);
      this.messages.add({ severity: 'success', summary: 'Entry deleted' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not delete entry',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly saving = computed(() => this.updateEntryMutation.isPending());

  readonly displayRows = computed(() => {
    const data = this.ledger();
    if (!data) return [] as LedgerDisplayRow[];

    const rows: LedgerDisplayRow[] = [];
    for (const entry of data.rows) {
      const items = this.purchaseItems(entry);
      if (items.length > 0) {
        items.forEach((item, index) => {
          rows.push({
            entry,
            isFirst: index === 0,
            itemName: this.purchaseItemName(item),
            unit: this.purchaseItemUnit(item),
            qty: item.quantity,
            rate: item.rate,
          });
        });
      } else {
        rows.push({
          entry,
          isFirst: true,
          itemName: '',
          unit: '',
          qty: null,
          rate: null,
        });
      }
    }
    return rows;
  });

  constructor() {
    effect(() => {
      const rows = this.partiesQuery.data();
      if (!rows || this.partiesInitialized) return;
      this.partiesInitialized = true;
      untracked(() => {
        const partyId = this.route.snapshot.queryParamMap.get('partyId');
        if (partyId && rows.some((p) => p._id === partyId)) {
          this.selectedPartyId = partyId;
          this.loadLedger();
        } else if (rows.length === 1) {
          this.selectedPartyId = rows[0]._id;
          this.syncPartyQuery(rows[0]._id);
          this.loadLedger();
        }
      });
    });
  }

  onPartyChange(): void {
    this.syncPartyQuery(this.selectedPartyId);
    if (this.selectedPartyId) {
      this.loadLedger();
    } else {
      this.partyFilter.set(null);
      this.loadRequested.set(false);
    }
  }

  applyFilters(): void {
    if (!this.selectedPartyId) {
      this.messages.add({
        severity: 'warn',
        summary: 'Select a party',
        detail: 'Choose a party to view its ledger.',
      });
      return;
    }
    this.loadLedger();
  }

  resetCurrentMonth(): void {
    const now = new Date();
    this.fromDate = startOfMonth(now);
    this.toDate = endOfMonth(now);
    if (this.selectedPartyId) {
      this.loadLedger();
    }
  }

  resetLastMonth(): void {
    const now = new Date();
    this.fromDate = startOfLastMonth(now);
    this.toDate = endOfLastMonth(now);
    if (this.selectedPartyId) {
      this.loadLedger();
    }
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

  openEdit(entry: AccountEntry): void {
    this.editingEntryId.set(entry._id);
    this.editForm.reset({
      type: entry.type,
      date: new Date(entry.date),
      amount: entry.amount,
      particular: entry.particular || '',
    });
    this.editDialogVisible.set(true);
  }

  confirmDelete(entry: AccountEntry): void {
    this.confirm.confirm({
      header: 'Delete entry?',
      message: `Remove this ${entryTypeLabel(entry.type, entry.source).toLowerCase()} entry of ${formatCurrency(entry.amount)}?`,
      icon: 'pi pi-trash',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      acceptIcon: 'pi pi-trash',
      accept: () => this.deleteEntryMutation.mutate(entry._id),
    });
  }

  saveEdit(): void {
    const id = this.editingEntryId();
    if (!id) return;
    if (this.editForm.invalid) {
      this.editForm.markAllAsTouched();
      toastMissingRequired(this.messages);
      return;
    }
    const v = this.editForm.getRawValue();
    this.updateEntryMutation.mutate({
      id,
      payload: {
        type: v.type,
        date: toIsoDate(v.date),
        amount: Number(v.amount),
        particular: v.particular.trim() ? toUpperAlpha(v.particular.trim()) : undefined,
      },
    });
  }

  formatBalance(balance: number): ReturnType<typeof formatAccountBalance> {
    return formatAccountBalance(balance);
  }

  selectedPartyBalance(): ReturnType<typeof formatAccountBalance> | null {
    if (!this.selectedPartyId) return null;
    const party = this.parties().find((p) => p._id === this.selectedPartyId);
    if (!party) return null;
    return formatAccountBalance(party.currentBalance ?? party.openingBalance);
  }

  formatAmount(value: number): string {
    return formatCurrency(value);
  }

  formatDate(value: string | Date): string {
    return formatDisplayDate(value);
  }

  entryLabel(entry: AccountEntry): string {
    return entryTypeLabel(entry.type, entry.source ?? 'manual');
  }

  isPurchaseLinked(entry: AccountEntry): boolean {
    return isPurchaseLinkedSource(entry.source);
  }

  isPurchaseEntry(entry: AccountEntry): boolean {
    return entry.source === 'purchase' && !!entry.purchase && typeof entry.purchase === 'object';
  }

  purchaseDetails(entry: AccountEntry): LedgerPurchase | null {
    if (!entry.purchase || typeof entry.purchase === 'string') return null;
    return entry.purchase;
  }

  purchaseItems(entry: AccountEntry): PurchaseItem[] {
    return this.purchaseDetails(entry)?.items ?? [];
  }

  purchaseHeader(entry: AccountEntry): string | null {
    const purchase = this.purchaseDetails(entry);
    if (!purchase) return entry.particular || null;
    const parts: string[] = [];
    if (purchase.invoiceNumber?.trim()) {
      parts.push(`Invoice ${purchase.invoiceNumber.trim()}`);
    }
    if (purchase.remarks?.trim()) {
      parts.push(purchase.remarks.trim());
    }
    return parts.length ? parts.join(' · ') : entry.particular || 'Purchase';
  }

  purchaseItemName(item: PurchaseItem): string {
    if (typeof item.item === 'object' && item.item) {
      return item.item.name;
    }
    return 'Item';
  }

  purchaseItemUnit(item: PurchaseItem): string {
    if (typeof item.item === 'object' && item.item?.unit) {
      return item.item.unit;
    }
    return '';
  }

  particularText(entry: AccountEntry): string {
    if (this.isPurchaseEntry(entry)) {
      return this.purchaseHeader(entry) || entry.particular || '—';
    }
    return entry.particular || '—';
  }

  private buildExportTable() {
    const data = this.ledger();
    if (!data?.rows.length) {
      this.messages.add({
        severity: 'warn',
        summary: 'Nothing to export',
        detail: 'Load a ledger with entries first.',
      });
      return null;
    }

    const headers = [
      'Date',
      'Type',
      'Particular',
      'Item',
      'Unit',
      'Qty',
      'Rate',
      'Debit',
      'Credit',
      'Balance',
    ];
    const rows: ExportCell[][] = [];

    for (const row of data.rows) {
      const items = this.purchaseItems(row);
      const typeLabel = this.entryLabel(row);
      const particular = this.isPurchaseEntry(row)
        ? this.purchaseHeader(row) || row.particular || ''
        : row.particular || '';
      const debit = row.type === 'debit' ? row.amount : '';
      const credit = row.type === 'credit' ? row.amount : '';
      const balance = row.balance ?? '';

      if (items.length > 0) {
        items.forEach((item, index) => {
          rows.push([
            index === 0 ? this.formatDate(row.date) : '',
            index === 0 ? typeLabel : '',
            index === 0 ? particular : '',
            this.purchaseItemName(item),
            this.purchaseItemUnit(item),
            item.quantity,
            item.rate,
            index === 0 ? debit : '',
            index === 0 ? credit : '',
            index === 0 ? balance : '',
          ]);
        });
      } else {
        rows.push([
          this.formatDate(row.date),
          typeLabel,
          particular,
          '',
          '',
          '',
          '',
          debit,
          credit,
          balance,
        ]);
      }
    }

    const from = this.fromFilter() || toIsoDate(this.fromDate);
    const to = this.toFilter() || toIsoDate(this.toDate);

    return {
      title: `Account ledger · ${data.party.name}`,
      subtitle: `${formatDisplayDate(from)} to ${formatDisplayDate(to)} · Opening ${this.formatAmount(data.openingBalance)} · Closing ${this.formatAmount(data.closingBalance)}`,
      headers,
      rows,
      filename: `ledger-${data.party.name.replace(/\s+/g, '-')}`,
    };
  }

  private loadLedger(): void {
    if (!this.selectedPartyId) return;
    this.partyFilter.set(this.selectedPartyId);
    this.fromFilter.set(toIsoDate(this.fromDate));
    this.toFilter.set(toIsoDate(this.toDate));
    this.loadRequested.set(true);
  }

  private syncPartyQuery(partyId: string | null): void {
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: partyId ? { partyId } : {},
      replaceUrl: true,
    });
  }
}
