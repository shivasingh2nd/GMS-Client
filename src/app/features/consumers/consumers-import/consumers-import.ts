import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MessageService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { TableModule } from 'primeng/table';
import { lastValueFrom } from 'rxjs';
import {
  ConsumerImportResult,
  Distributor,
} from '../../../core/models/gms.models';
import { ConsumerService } from '../../../core/services/api/consumer.service';
import { DistributorService } from '../../../core/services/api/distributor.service';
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
  autoMapColumns,
  availableHeaders,
  buildImportRows,
  emptyMapping,
  ImportColumnMapping,
  ImportField,
  ImportFieldSpec,
  ImportRow,
  IMPORT_FIELDS,
  isIgnoredHeader,
  ParsedSheet,
} from '../../../core/utils/consumer-import';

/** The server rejects anything larger, so long sheets go up in several requests. */
const IMPORT_BATCH_SIZE = 700;

type RowOutcome = { kind: 'created' | 'skipped' | 'failed'; reason: string };

@Component({
  selector: 'app-consumers-import',
  imports: [FormsModule, RouterLink, Button, Select, TableModule],
  templateUrl: './consumers-import.html',
})
export class ConsumersImportPage {
  private readonly api = inject(ConsumerService);
  private readonly distributorsApi = inject(DistributorService);
  private readonly messages = inject(MessageService);
  private readonly queryClient = injectQueryClient();
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');

  readonly fields = IMPORT_FIELDS;

  readonly distributorId = signal<string | null>(null);
  readonly fileName = signal<string | null>(null);
  readonly parsing = signal(false);
  readonly sheet = signal<ParsedSheet | null>(null);
  readonly mapping = signal<ImportColumnMapping>(emptyMapping());
  readonly missingFields = signal<ImportField[]>([]);
  readonly mappingOpen = signal(false);
  readonly selected = signal<ImportRow[]>([]);
  readonly outcomes = signal<Record<string, RowOutcome>>({});
  readonly summary = signal<ConsumerImportResult | null>(null);

  readonly distributorsQuery = injectQuery(() => ({
    queryKey: queryKeys.distributors.list(),
    queryFn: () => lastValueFrom(this.distributorsApi.list()),
    staleTime: STALE.distributors,
  }));

  readonly distributors = computed(() => this.distributorsQuery.data() ?? ([] as Distributor[]));

  readonly headers = computed(() => this.sheet()?.headers ?? []);

  readonly unresolvedFields = computed(() =>
    this.fields.filter(
      (spec) => !this.mapping()[spec.field] && !this.missingFields().includes(spec.field),
    ),
  );

  readonly mappingResolved = computed(() => {
    const mapping = this.mapping();
    return !!mapping.consumerNumber && !!mapping.name && !this.unresolvedFields().length;
  });

  readonly showMapping = computed(() => !!this.sheet() && (this.mappingOpen() || !this.mappingResolved()));

  readonly rows = computed(() => {
    const sheet = this.sheet();
    if (!sheet || !this.mappingResolved()) return [] as ImportRow[];
    return buildImportRows(sheet, this.mapping());
  });

  readonly readyRows = computed(() => this.rows().filter((row) => row.status === 'ready'));
  readonly selectedReadyRows = computed(() =>
    this.selected().filter((row) => row.status === 'ready'),
  );
  readonly skippedRowCount = computed(() => this.rows().length - this.readyRows().length);

  readonly importMutation = injectMutation(() => ({
    mutationFn: async (rows: ImportRow[]) => {
      const distributor = this.distributorId();
      if (!distributor) throw new Error('Select a distributor first');

      const merged: ConsumerImportResult = { created: [], skipped: [], failed: [] };
      for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
        const batch = rows.slice(start, start + IMPORT_BATCH_SIZE);
        const result = await lastValueFrom(
          this.api.importBatch({
            distributor,
            consumers: batch.map((row) => ({
              consumerNumber: row.consumerNumber,
              name: row.name,
              fatherName: row.fatherName || undefined,
              phone: row.phone || undefined,
              address: row.address || undefined,
            })),
          }),
        );
        merged.created.push(...result.created);
        merged.skipped.push(...result.skipped);
        merged.failed.push(...result.failed);
      }
      return merged;
    },
    onSuccess: async (result: ConsumerImportResult) => {
      await invalidateAfter.consumer(this.queryClient);
      this.summary.set(result);
      this.outcomes.update((current) => {
        const next = { ...current };
        for (const consumerNumber of result.created) {
          next[consumerNumber] = { kind: 'created', reason: 'Imported' };
        }
        for (const row of result.skipped) {
          next[row.consumerNumber] = { kind: 'skipped', reason: row.reason };
        }
        for (const row of result.failed) {
          next[row.consumerNumber] = { kind: 'failed', reason: row.reason };
        }
        return next;
      });
      this.selected.set([]);
      this.messages.add({
        severity: result.created.length ? 'success' : 'warn',
        summary: `${result.created.length} consumer${result.created.length === 1 ? '' : 's'} imported`,
        detail: result.skipped.length
          ? `${result.skipped.length} already existed or repeated.`
          : undefined,
      });
    },
    onError: (err: unknown) => {
      this.messages.add({
        severity: 'error',
        summary: 'Import failed',
        detail: apiErrorMessage(err),
      });
    },
  }));

  readonly importing = computed(() => this.importMutation.isPending());

  openFilePicker(): void {
    this.fileInput().nativeElement.click();
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    this.parsing.set(true);
    this.resetSheet();
    this.fileName.set(file.name);

    try {
      const sheet = await this.readSheet(file);
      if (!sheet.headers.length || !sheet.rows.length) {
        this.fileName.set(null);
        this.messages.add({
          severity: 'warn',
          summary: 'Nothing to import',
          detail: 'The first sheet has no header row or no data rows.',
        });
        return;
      }

      this.sheet.set(sheet);
      this.mapping.set(autoMapColumns(sheet.headers));
      this.missingFields.set([]);
      this.mappingOpen.set(!this.mappingResolved());
      this.resetSelection();

      if (this.mappingResolved()) {
        this.messages.add({
          severity: 'success',
          summary: 'Columns matched',
          detail: `${this.rows().length} rows read from ${file.name}.`,
        });
      }
    } catch (error) {
      console.error('Consumer import parse failed', error);
      this.fileName.set(null);
      this.messages.add({
        severity: 'error',
        summary: 'Could not read the file',
        detail: 'Upload a .csv, .xlsx or .xls file exported from your spreadsheet.',
      });
    } finally {
      this.parsing.set(false);
    }
  }

  headerOptions(field: ImportField): string[] {
    return availableHeaders(this.headers(), this.mapping(), field).filter(
      (header) => !isIgnoredHeader(header) || this.mapping()[field] === header,
    );
  }

  mappedHeader(field: ImportField): string | null {
    return this.mapping()[field];
  }

  isMarkedMissing(field: ImportField): boolean {
    return this.missingFields().includes(field);
  }

  setColumn(field: ImportField, header: string | null): void {
    this.mapping.update((current) => ({ ...current, [field]: header }));
    if (header) {
      this.missingFields.update((fields) => fields.filter((item) => item !== field));
    }
    this.resetSelection();
  }

  markMissing(field: ImportField): void {
    this.mapping.update((current) => ({ ...current, [field]: null }));
    this.missingFields.update((fields) =>
      fields.includes(field) ? fields : [...fields, field],
    );
    this.resetSelection();
  }

  fieldStatus(spec: ImportFieldSpec): 'matched' | 'missing' | 'unresolved' {
    if (this.mapping()[spec.field]) return 'matched';
    return this.isMarkedMissing(spec.field) ? 'missing' : 'unresolved';
  }

  confirmMapping(): void {
    if (!this.mappingResolved()) return;
    this.mappingOpen.set(false);
    this.resetSelection();
  }

  editMapping(): void {
    this.mappingOpen.set(true);
  }

  outcomeFor(row: ImportRow): RowOutcome | null {
    return this.outcomes()[row.consumerNumber] ?? null;
  }

  importSelected(): void {
    this.startImport(this.selectedReadyRows());
  }

  importAllReady(): void {
    this.startImport(this.readyRows());
  }

  startOver(): void {
    this.fileName.set(null);
    this.resetSheet();
  }

  private startImport(rows: ImportRow[]): void {
    if (!this.distributorId()) {
      this.messages.add({
        severity: 'warn',
        summary: 'Select distributor',
        detail: 'Choose the distributor these consumers belong to.',
      });
      return;
    }
    if (!rows.length) {
      this.messages.add({
        severity: 'warn',
        summary: 'Nothing to import',
        detail: 'Select at least one row that is ready.',
      });
      return;
    }
    this.importMutation.mutate(rows);
  }

  private resetSelection(): void {
    this.selected.set(this.rows().filter((row) => row.status === 'ready'));
    this.outcomes.set({});
    this.summary.set(null);
  }

  private resetSheet(): void {
    this.sheet.set(null);
    this.mapping.set(emptyMapping());
    this.missingFields.set([]);
    this.mappingOpen.set(false);
    this.selected.set([]);
    this.outcomes.set({});
    this.summary.set(null);
  }

  private async readSheet(file: File): Promise<ParsedSheet> {
    const XLSX = await import('@e965/xlsx');
    const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!firstSheet) return { headers: [], rows: [] };

    const matrix = XLSX.utils.sheet_to_json<string[]>(firstSheet, {
      header: 1,
      raw: false,
      defval: '',
      blankrows: false,
    });

    const headerIndex = matrix.findIndex(
      (row) => row.filter((cell) => String(cell ?? '').trim()).length >= 2,
    );
    if (headerIndex < 0) return { headers: [], rows: [] };

    const headers = matrix[headerIndex].map((cell, index) => {
      const label = String(cell ?? '').trim();
      return label || `Column ${index + 1}`;
    });

    return {
      headers,
      rows: matrix
        .slice(headerIndex + 1)
        .map((row) => headers.map((_, index) => String(row[index] ?? '').trim())),
    };
  }
}
