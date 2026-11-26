import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { TableLazyLoadEvent, TableModule } from 'primeng/table';
import { lastValueFrom } from 'rxjs';
import { Distributor } from '../../../core/models/gms.models';
import { ConsumerService } from '../../../core/services/api/consumer.service';
import { DistributorService } from '../../../core/services/api/distributor.service';
import { DueConsumerFilters, injectQuery, queryKeys, STALE } from '../../../core/query';
import { toIsoDate, formatDisplayDate } from '../../../core/utils/date';
import { distributorLabel } from '../../../core/utils/distributor';
import { QueryState } from '../../../shared/query-state/query-state';

const PAGE_SIZE = 50;

@Component({
  selector: 'app-due-consumers-page',
  imports: [FormsModule, Button, Select, TableModule, QueryState],
  templateUrl: './due-consumers-page.html',
})
export class DueConsumersPage {
  private readonly api = inject(ConsumerService);
  private readonly distributorsApi = inject(DistributorService);

  readonly pageSize = PAGE_SIZE;
  readonly formatDate = formatDisplayDate;
  readonly distributorLabel = distributorLabel;

  readonly distributorId = signal<string | null>(null);
  /** Hidden by default: never-booked consumers are most of the master list. */
  readonly showNeverBooked = signal(false);
  readonly page = signal(1);

  // Part of the query key, so the list refreshes on its own after midnight.
  private readonly today = toIsoDate(new Date());

  private readonly filters = computed<DueConsumerFilters>(() => ({
    today: this.today,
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

  refresh(): void {
    this.dueQuery.refetch();
  }
}
