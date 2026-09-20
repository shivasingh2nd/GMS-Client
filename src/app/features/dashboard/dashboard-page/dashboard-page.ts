import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { lastValueFrom } from 'rxjs';
import { DashboardService } from '../../../core/services/api/dashboard.service';
import { injectQuery, queryKeys, STALE } from '../../../core/query';
import { apiErrorMessage } from '../../../core/utils/api-error';
import { toIsoDate } from '../../../core/utils/date';
import { QueryState } from '../../../shared/query-state/query-state';

@Component({
  selector: 'app-dashboard-page',
  imports: [RouterLink, Button, QueryState],
  templateUrl: './dashboard-page.html',
})
export class DashboardPage {
  private readonly api = inject(DashboardService);
  private readonly today = toIsoDate(new Date());

  readonly statsQuery = injectQuery(() => ({
    queryKey: queryKeys.dashboard.stats(this.today),
    queryFn: () => lastValueFrom(this.api.stats(this.today)),
    staleTime: STALE.dashboard,
  }));

  readonly consumerCount = computed(() => this.statsQuery.data()?.consumers ?? null);
  readonly dacsToday = computed(() => this.statsQuery.data()?.dacsToday ?? null);
  readonly loading = computed(() => this.statsQuery.isPending() && !this.statsQuery.data());
  readonly hasError = computed(() => this.statsQuery.isError());
  readonly errorDetail = computed(() => {
    const err = this.statsQuery.error();
    return err ? apiErrorMessage(err) : '';
  });

  retry(): void {
    this.statsQuery.refetch();
  }
}
