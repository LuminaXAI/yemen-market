'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';

/** الدفعة 70: إتاحة السائق الذاتية؛ الفرض خادمي عند التعيين. */
interface Availability {
  declared: boolean;
  status: 'available' | 'unavailable' | 'unknown';
  unavailableUntil: string | null;
  preferredGovernorateCode: string | null;
  version: number;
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

export default function DriverAvailability(
  { showToast }: { showToast: (t: string, e?: boolean) => void },
) {
  useLanguage();
  const [data, setData] = useState<{
    availability: Availability; noteAr: string; noteEn: string;
  } | null>(null);
  const [status, setStatus] = useState<'available' | 'unavailable'>(
    'available');
  const [until, setUntil] = useState('');
  const [gov, setGov] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const b = await api<{ data: typeof data }>('driver/availability');
      setData(b.data);
      if (b.data?.availability.status === 'unavailable') {
        setStatus('unavailable');
      }
      setGov(b.data?.availability.preferredGovernorateCode ?? '');
    } catch (e) {
      setError(e instanceof Error ? e.message
        : tt('driver.availability.failed'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const b = await api<{
        data: { availability: Availability; alreadyApplied: boolean };
      }>('driver/availability', {
        method: 'PUT',
        body: JSON.stringify({
          status,
          unavailableUntil: status === 'unavailable' && until
            ? new Date(until).toISOString() : null,
          preferredGovernorateCode: gov.trim() || null,
          expectedVersion: data?.availability.version ?? 0,
        }),
      });
      showToast(b.data.alreadyApplied
        ? tt('driver.availability.already')
        : tt('driver.availability.saved'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('driver.availability.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <section className="panel"><p>{error}</p></section>;
  if (!data) {
    return (
      <section className="panel" aria-busy="true">
        <p>{tt('driver.availability.loading')}</p>
      </section>
    );
  }
  const current = data.availability.status;
  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('driver.availability.title')}</h2>
      <p className="muted">{tt('driver.availability.intro')}</p>
      <p>
        {tt('driver.availability.current')}:{' '}
        <strong>{tt(`driver.availability.${current}`)}</strong>
        {data.availability.unavailableUntil
          ? ` (${data.availability.unavailableUntil})` : ''}
      </p>
      <p className="muted">{dataText(data.noteAr, data.noteEn)}</p>
      <label>
        {tt('driver.availability.status')}
        <select
          value={status}
          onChange={(e) => setStatus(
            e.target.value as 'available' | 'unavailable')}
        >
          <option value="available">
            {tt('driver.availability.available')}
          </option>
          <option value="unavailable">
            {tt('driver.availability.unavailable')}
          </option>
        </select>
      </label>
      {status === 'unavailable' ? (
        <label>
          {tt('driver.availability.until')}
          <input
            type="datetime-local" value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>
      ) : null}
      <label>
        {tt('driver.availability.governorate')}
        <input value={gov} onChange={(e) => setGov(e.target.value)} />
      </label>
      <button
        className="btn btn-gold" disabled={busy}
        onClick={() => void save()}
      >
        {tt('driver.availability.save')}
      </button>
    </section>
  );
}
