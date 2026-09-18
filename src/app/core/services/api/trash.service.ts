import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import { TrashModule, TrashResponse } from '../../models/gms.models';

@Injectable({ providedIn: 'root' })
export class TrashService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/trash`;

  list() {
    return this.http.get<TrashResponse>(this.base);
  }

  purge(module: TrashModule, id: string, password: string) {
    return this.http.delete<{ message: string }>(`${this.base}/${module}/${id}`, {
      body: { password },
    });
  }
}
