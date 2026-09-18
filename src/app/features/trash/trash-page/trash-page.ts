import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Password } from 'primeng/password';
import { Select } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { Tag } from 'primeng/tag';
import { lastValueFrom } from 'rxjs';
import { TrashEntry, TrashModule } from '../../../core/models/gms.models';
import { TrashService } from '../../../core/services/api/trash.service';
import {
  injectMutation,
  injectQuery,
  injectQueryClient,
  queryKeys,
  STALE,
} from '../../../core/query';
import { apiErrorMessage } from '../../../core/utils/api-error';
import { formatCurrency } from '../../../core/utils/account-balance';
import { toastMissingRequired } from '../../../core/utils/form-validation';
import { QueryState } from '../../../shared/query-state/query-state';

const MODULE_LABELS: Record<TrashModule, string> = {
  dac: 'DAC',
  consumer: 'Consumer',
  distributor: 'Distributor',
  purchase: 'Purchase',
  accountEntry: 'Account Entry',
  party: 'Party',
  item: 'Item',
};

@Component({
  selector: 'app-trash-page',
  imports: [
    DatePipe,
    FormsModule,
    ReactiveFormsModule,
    Button,
    Dialog,
    InputText,
    Password,
    Select,
    TableModule,
    Tag,
    QueryState,
  ],
  templateUrl: './trash-page.html',
})
export class TrashPage {
  private readonly api = inject(TrashService);
  private readonly fb = inject(FormBuilder);
  private readonly messages = inject(MessageService);
  private readonly queryClient = injectQueryClient();

  readonly trashQuery = injectQuery(() => ({
    queryKey: queryKeys.trash.list(),
    queryFn: () => lastValueFrom(this.api.list()),
    staleTime: STALE.trash,
  }));

  readonly filterModule = signal<TrashModule | null>(null);
  readonly search = signal('');
  readonly pendingEntry = signal<TrashEntry | null>(null);
  readonly dialogVisible = signal(false);

  readonly form = this.fb.nonNullable.group({
    password: ['', Validators.required],
  });

  readonly loading = computed(() => this.trashQuery.isPending() && !this.trashQuery.data());
  readonly loadError = computed(() => this.trashQuery.isError());
  readonly total = computed(() => this.trashQuery.data()?.total ?? 0);

  readonly moduleOptions = computed(() => {
    const counts = this.trashQuery.data()?.counts;
    return (Object.keys(MODULE_LABELS) as TrashModule[]).map((value) => ({
      value,
      label: counts ? `${MODULE_LABELS[value]} (${counts[value] ?? 0})` : MODULE_LABELS[value],
    }));
  });

  readonly rows = computed(() => {
    const all = this.trashQuery.data()?.items ?? [];
    const module = this.filterModule();
    const term = this.search().trim().toLowerCase();

    return all.filter((row) => {
      if (module && row.module !== module) return false;
      if (!term) return true;
      return [row.title, row.subtitle, row.detail, row.moduleLabel]
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  });

  readonly hasActiveFilters = computed(() => !!this.filterModule() || !!this.search().trim());

  readonly purgeMutation = injectMutation(() => ({
    mutationFn: (input: { row: TrashEntry; password: string }) =>
      lastValueFrom(this.api.purge(input.row.module, input.row._id, input.password)),
    onSuccess: async () => {
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.trash.all });
      this.closeDialog();
      this.messages.add({ severity: 'success', summary: 'Entry permanently deleted' });
    },
    onError: (err) => {
      this.messages.add({
        severity: 'error',
        summary: 'Could not delete entry',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly purging = computed(() => this.purgeMutation.isPending());

  clearFilters(): void {
    this.filterModule.set(null);
    this.search.set('');
  }

  retryLoad(): void {
    this.trashQuery.refetch();
  }

  refresh(): void {
    this.trashQuery.refetch();
  }

  amountLabel(row: TrashEntry): string {
    return row.amount != null ? formatCurrency(row.amount) : '—';
  }

  openPurge(row: TrashEntry): void {
    this.pendingEntry.set(row);
    this.form.reset({ password: '' });
    this.dialogVisible.set(true);
  }

  onDialogVisible(visible: boolean): void {
    this.dialogVisible.set(visible);
    if (!visible) {
      this.pendingEntry.set(null);
      this.form.reset({ password: '' });
    }
  }

  closeDialog(): void {
    this.onDialogVisible(false);
  }

  confirmPurge(): void {
    const row = this.pendingEntry();
    if (!row) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      toastMissingRequired(this.messages);
      return;
    }
    this.purgeMutation.mutate({
      row,
      password: this.form.getRawValue().password,
    });
  }
}
