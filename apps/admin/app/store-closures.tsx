'use client';
import { useLanguage } from './language-client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  apiErrorMessage,
  type AdminStoreClosure, type AdminStoreClosuresOverview,
} from '@/lib/logic';

/**
 * الدفعة 69: إدارة إغلاق المتجر — قائمة عبر البائعين
 * بفلتر حالة وعدّادات، وإلغاء إداري بسبب موثق (مجدول
 * يُلغى ونشط يُنهى مبكراً) بصلاحيات sellers المصنفة
 * خادمياً؛ الواجهة تخفي أزرار الكتابة فقط.
 */
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(apiErrorMessage(b));
  return b as T;
}

const STATES = ['', 'scheduled', 'active', 'ended', 'cancelled'] as const;

export default function AdminStoreClosures(
  { say, permissions }: {
    say: (t: string, e?: boolean) => void; permissions?: string[];
  },
) {
  useLanguage();
  const canWrite = !permissions || permissions.includes('sellers:write');
  const [data, setData] = useState<AdminStoreClosuresOverview | null>(null);
  const [state, setState] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<AdminStoreClosure | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (nextState: string, nextPage = 1) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams({
        page: String(nextPage), pageSize: '50',
      });
      if (nextState) params.set('state', nextState);
      const b = await api<{ data: AdminStoreClosuresOverview }>(
        `admin/store-closures?${params}`);
      setData(b.data);
    } catch (e) {
      setError(e instanceof Error ? e.message
        : tt('admin.storeClosures.failed'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(state); }, [load, state]);

  const confirm = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const b = await api<{ data: { alreadyApplied: boolean } }>(
        `admin/sellers/${encodeURIComponent(target.sellerId)}`
        + `/store-closure/${encodeURIComponent(target.id)}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: reason.trim(),
            expectedVersion: target.version,
          }),
        });
      say(b.data.alreadyApplied
        ? tt('admin.storeClosures.already')
        : tt('admin.storeClosures.done'));
      setTarget(null); setReason('');
      await load(state, data?.page ?? 1);
    } catch (e) {
      say(e instanceof Error ? e.message
        : tt('admin.storeClosures.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = (s: AdminStoreClosure['state']) =>
    tt(`admin.storeClosures.${s}`);

  return (
    <section>
      <h2>{tt('admin.storeClosures.title')}</h2>
      <p>{tt('admin.storeClosures.intro')}</p>
      {!canWrite && <p>{tt('admin.storeClosures.readOnly')}</p>}
      <div className="row" role="group">
        {STATES.map((s) => (
          <button
            key={s || 'all'}
            className="btn btn-ghost btn-sm"
            aria-pressed={state === s}
            onClick={() => setState(s)}
          >
            {s ? stateLabel(s as AdminStoreClosure['state'])
              : tt('admin.storeClosures.all')}
          </button>
        ))}
      </div>
      {data && (
        <p>{tt('admin.storeClosures.counts', {
          v0: String(data.counts.scheduled),
          v1: String(data.counts.active),
          v2: String(data.counts.ended),
          v3: String(data.counts.cancelled),
        })}</p>
      )}
      {loading && <p>{tt('admin.storeClosures.loading')}</p>}
      {error && <p role="alert">{error}</p>}
      {data && data.items.length === 0 && !loading && (
        <p>{tt('admin.storeClosures.empty')}</p>
      )}
      <div className="grid" style={{ marginTop: 16 }}>
        {data?.items.map((item) => (
          <article key={item.id} className="card">
            <h3>
              {dataText(item.seller.nameAr, item.seller.nameEn)}
              {item.seller.isDemo
                ? ` · ${tt('admin.storeClosures.demo')}` : ''}
            </h3>
            <p><strong>{stateLabel(item.state)}</strong></p>
            <p>
              {tt('admin.storeClosures.from')}: {formatDate(item.startsAt)}
              {' · '}
              {tt('admin.storeClosures.until')}: {formatDate(item.effectiveEndsAt)}
            </p>
            {(item.messageAr || item.messageEn) && (
              <p>{tt('admin.storeClosures.message')}: {
                dataText(item.messageAr ?? '', item.messageEn ?? '')}</p>
            )}
            {canWrite
              && (item.state === 'scheduled' || item.state === 'active')
              && target?.id !== item.id && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => { setTarget(item); setReason(''); }}
              >
                {item.state === 'scheduled'
                  ? tt('admin.storeClosures.cancel')
                  : tt('admin.storeClosures.endEarly')}
              </button>
            )}
            {target?.id === item.id && (
              <div>
                <label>
                  {tt('admin.storeClosures.reason')}
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={300}
                  />
                </label>
                <div className="row">
                  <button
                    className="btn btn-gold btn-sm"
                    disabled={busy || reason.trim().length < 3}
                    onClick={() => void confirm()}
                  >
                    {tt('admin.storeClosures.confirm')}
                  </button>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setTarget(null)}
                  >
                    {tt('admin.storeClosures.back')}
                  </button>
                </div>
              </div>
            )}
          </article>
        ))}
      </div>

      { data && (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn btn-ghost btn-sm"
            disabled={data.page <= 1}
            onClick={() => void load(state, data.page - 1)}>
            {tt('admin.app.previous')}
          </button>
          <span>{tt('admin.app.page')}{data.page}{' '}
            {tt('admin.app.of')}{data.totalPages}
            {' · '}{data.total}</span>
          <button className="btn btn-ghost btn-sm"
            disabled={data.page >= data.totalPages}
            onClick={() => void load(state, data.page + 1)}>
            {tt('admin.app.next')}
          </button>
        </div>
      )}
    </section>
  );
}
