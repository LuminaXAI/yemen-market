'use client';
import { useLanguage } from './language-client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';

/**
 * الدفعة 71: إشراف إعلانات المتاجر بصلاحيات sellers
 * المصنفة خادمياً؛ زر الإخفاء يظهر بصلاحية الكتابة فقط.
 */
interface Announcement {
  id: string;
  titleAr: string; titleEn: string | null;
  bodyAr: string; bodyEn: string | null;
  status: string; startsAt: string; endsAt: string; version: number;
  seller?: { nameAr: string; nameEn: string | null };
}
interface Overview {
  items: Announcement[];
  total: number; page: number; pageSize: number; totalPages: number;
  counts: Record<string, number>;
  noteAr: string; noteEn: string;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

const STATE_KEY: Record<string, string> = {
  active: 'admin.sellerAnnouncements.active',
  scheduled: 'admin.sellerAnnouncements.scheduled',
  expired: 'admin.sellerAnnouncements.expired',
  ended: 'admin.sellerAnnouncements.ended',
  hidden: 'admin.sellerAnnouncements.hiddenState',
  cancelled: 'admin.sellerAnnouncements.cancelledState',
};

export default function AdminSellerAnnouncements(
  { say, permissions }: {
    say: (t: string, e?: boolean) => void; permissions?: string[];
  },
) {
  useLanguage();
  const canWrite = !permissions || permissions.includes('sellers:write');
  const [data, setData] = useState<Overview | null>(null);
  const [filter, setFilter] = useState('');
  const [target, setTarget] = useState<Announcement | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (next: string, nextPage = 1) => {
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '50',
      });
      if (next) params.set('status', next);
      const b = await api<{ data: Overview }>(
        `admin/seller-announcements?${params}`);
      setData(b.data);
    } catch (e) {
      const m = e instanceof Error ? e.message
        : tt('admin.sellerAnnouncements.failed');
      setError(m); say(m, true);
    }
  }, [say]);
  useEffect(() => { void load(filter); }, [load, filter]);

  const hide = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await api(`admin/seller-announcements/${target.id}/hide`, {
        method: 'POST',
        body: JSON.stringify({
          reason, expectedVersion: target.version,
        }),
      });
      say(tt('admin.sellerAnnouncements.hidden'));
      setTarget(null); setReason('');
      await load(filter, data?.page ?? 1);
    } catch (e) {
      say(e instanceof Error ? e.message
        : tt('admin.sellerAnnouncements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <section className="panel"><p>{error}</p></section>;
  if (!data) {
    return (
      <section className="panel" aria-busy="true">
        <p>{tt('admin.sellerAnnouncements.loading')}</p>
      </section>
    );
  }
  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('admin.sellerAnnouncements.title')}</h2>
      <p className="muted">{tt('admin.sellerAnnouncements.intro')}</p>
      <p className="muted">{tt('admin.sellerAnnouncements.activeEndNote')}</p>
      <p className="muted">{dataText(data.noteAr, data.noteEn)}</p>
      <label>
        {tt('admin.sellerAnnouncements.title')}
        <select
          value={filter} onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">{tt('admin.sellerAnnouncements.all')}</option>
          {(['active', 'scheduled', 'expired', 'ended', 'hidden', 'cancelled'] as const).map((s) => (
            <option key={s} value={s}>
              {tt(STATE_KEY[s])} ({data.counts[s] ?? 0})
            </option>
          ))}
        </select>
      </label>
      {target ? (
        <div className="card">
          <label>
            {tt('admin.sellerAnnouncements.reason')}
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button
            className="btn btn-gold" disabled={busy || reason.trim().length < 3}
            onClick={() => void hide()}
          >
            {tt('admin.sellerAnnouncements.confirmHide')}
          </button>
          <button
            className="btn ghost" disabled={busy}
            onClick={() => setTarget(null)}
          >
            {tt('admin.sellerAnnouncements.cancel')}
          </button>
        </div>
      ) : null}
      {data.items.length === 0
        ? <p className="muted">{tt('admin.sellerAnnouncements.empty')}</p>
        : data.items.map((a) => (
          <article key={a.id} className="card">
            <h3>{dataText(a.titleAr, a.titleEn ?? undefined)}</h3>
            <p>{dataText(a.bodyAr, a.bodyEn ?? undefined)}</p>
            <p className="muted">
              {a.seller
                ? dataText(a.seller.nameAr, a.seller.nameEn ?? undefined)
                : ''}
              {' · '}{tt(STATE_KEY[a.status]
                ?? 'admin.sellerAnnouncements.active')}
              {' · '}{formatDate(a.endsAt)}
            </p>
            {canWrite && (a.status === 'active' || a.status === 'scheduled') ? (
              <button
                className="btn ghost small" disabled={busy}
                onClick={() => setTarget(a)}
              >
                {tt('admin.sellerAnnouncements.hide')}
              </button>
            ) : null}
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
