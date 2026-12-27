'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';

/** الدفعة 70: إتاحة السائقين للإدارة بصلاحية delivery:read. */
interface Row {
  driverUserId: string;
  nameAr: string | null;
  isDemo: boolean;
  activeTasks: number;
  availability: {
    status: string;
    unavailableUntil: string | null;
    preferredGovernorateCode: string | null;
  };
}
interface Overview {
  items: Row[];
  total: number; page: number; pageSize: number; totalPages: number;
  counts: { available: number; unavailable: number; unknown: number };
  noteAr: string; noteEn: string;
}

async function api<T>(path: string): Promise<T> {
  const r = await fetch(`/api/${path}`);
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

export default function AdminDriverAvailability(
  { say }: { say: (t: string, e?: boolean) => void },
) {
  useLanguage();
  const [data, setData] = useState<Overview | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async (next: string, nextPage = 1) => {
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '50',
      });
      if (next) params.set('status', next);
      const b = await api<{ data: Overview }>(
        `admin/drivers/availability?${params}`);
      setData(b.data);
    } catch (e) {
      const m = e instanceof Error ? e.message
        : tt('admin.driverAvailability.failed');
      setError(m); say(m, true);
    }
  }, [say]);
  useEffect(() => { void load(filter); }, [load, filter]);

  if (error) return <section className="panel"><p>{error}</p></section>;
  if (!data) {
    return (
      <section className="panel" aria-busy="true">
        <p>{tt('admin.driverAvailability.loading')}</p>
      </section>
    );
  }
  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('admin.driverAvailability.title')}</h2>
      <p className="muted">{tt('admin.driverAvailability.intro')}</p>
      <p className="muted">{dataText(data.noteAr, data.noteEn)}</p>
      <label>
        {tt('admin.driverAvailability.title')}
        <select
          value={filter} onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">{tt('admin.driverAvailability.all')}</option>
          {(['available', 'unavailable', 'unknown'] as const).map((s) => (
            <option key={s} value={s}>
              {tt(`admin.driverAvailability.${s}`)} ({data.counts[s]})
            </option>
          ))}
        </select>
      </label>
      {data.items.length === 0
        ? <p className="muted">{tt('admin.driverAvailability.empty')}</p>
        : data.items.map((d) => (
          <article key={d.driverUserId} className="card">
            <h3>{d.nameAr ?? d.driverUserId}{d.isDemo ? ' (demo)' : ''}</h3>
            <p>
              {tt(`admin.driverAvailability.${d.availability.status}`)}
              {' · '}{d.activeTasks}{' '}
              {tt('admin.driverAvailability.activeTasks')}
              {d.availability.preferredGovernorateCode
                ? ` · ${d.availability.preferredGovernorateCode}` : ''}
              {d.availability.unavailableUntil
                ? ` · ${d.availability.unavailableUntil}` : ''}
            </p>
          </article>
        ))}

      { data && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn btn-ghost btn-sm"
            disabled={data.page <= 1}
            onClick={() => void load(filter, data.page - 1)}>
            {tt('admin.app.previous')}
          </button>
          <span>{tt('admin.app.page')}{data.page}{' '}
            {tt('admin.app.of')}{data.totalPages}
            {' · '}{data.total}</span>
          <button className="btn btn-ghost btn-sm"
            disabled={data.page >= data.totalPages}
            onClick={() => void load(filter, data.page + 1)}>
            {tt('admin.app.next')}
          </button>
        </div>
      )}
    </section>
  );
}
