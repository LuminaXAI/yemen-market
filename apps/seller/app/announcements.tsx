'use client';
import { useLanguage } from './language-client';
import { tt, dataText, formatDate } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import { apiErrorMessage } from '@/lib/logic';

/** الدفعة 71: إعلانات متجر البائع لمتابعيه؛ الفرض خادمي. */
interface Announcement {
  id: string;
  titleAr: string; titleEn: string | null;
  bodyAr: string; bodyEn: string | null;
  status: string; startsAt: string; endsAt: string;
  followerCount: number; notifiedCount: number; version: number;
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
  active: 'seller.announcements.active',
  scheduled: 'seller.announcements.scheduled',
  expired: 'seller.announcements.expired',
  ended: 'seller.announcements.endedState',
  hidden: 'seller.announcements.hidden',
  cancelled: 'seller.announcements.cancelledState',
};

export default function SellerAnnouncements(
  { showToast }: { showToast: (t: string, e?: boolean) => void },
) {
  useLanguage();
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [form, setForm] = useState({
    titleAr: '', titleEn: '', bodyAr: '', bodyEn: '', durationDays: '7',
    startsAt: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [activeEnds, setActiveEnds] = useState<Record<string, string>>({});
  const [stopReason, setStopReason] = useState('');
  const [duplicateStarts, setDuplicateStarts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const b = await api<{ data: { items: Announcement[] } }>(
        'seller/announcements');
      setItems(b.data.items);
    } catch (e) {
      setError(e instanceof Error ? e.message
        : tt('seller.announcements.failed'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const publish = async () => {
    setBusy(true);
    try {
      if (editing) {
        await api(`seller/announcements/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            titleAr: form.titleAr,
            titleEn: form.titleEn || null,
            bodyAr: form.bodyAr,
            bodyEn: form.bodyEn || null,
            durationDays: Number(form.durationDays),
            ...(form.startsAt
              ? { startsAt: new Date(form.startsAt).toISOString() } : {}),
            expectedVersion: editing.version,
          }),
        });
        showToast(tt('seller.announcements.edited'));
        setEditing(null);
        setForm({
          titleAr: '', titleEn: '', bodyAr: '', bodyEn: '',
          durationDays: '7', startsAt: '',
        });
        await load();
        return;
      }
      const b = await api<{
        data: { noteAr: string; noteEn: string };
      }>('seller/announcements', {
        method: 'POST',
        body: JSON.stringify({
          titleAr: form.titleAr,
          titleEn: form.titleEn || undefined,
          bodyAr: form.bodyAr,
          bodyEn: form.bodyEn || undefined,
          durationDays: Number(form.durationDays),
          ...(form.startsAt
            ? { startsAt: new Date(form.startsAt).toISOString() } : {}),
        }),
      });
      showToast(
        `${tt('seller.announcements.published')} `
        + dataText(b.data.noteAr, b.data.noteEn));
      setForm({
        titleAr: '', titleEn: '', bodyAr: '', bodyEn: '',
        durationDays: '7', startsAt: '',
      });
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const end = async (a: Announcement) => {
    setBusy(true);
    try {
      await api(`seller/announcements/${a.id}/end`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: a.version }),
      });
      showToast(tt('seller.announcements.ended'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const adjustActiveEnd = async (a: Announcement) => {
    const value = activeEnds[a.id];
    if (!value) return;
    setBusy(true);
    try {
      await api(`seller/announcements/${a.id}/active-end`, {
        method: 'PATCH',
        body: JSON.stringify({
          endsAt: new Date(value).toISOString(),
          expectedVersion: a.version,
        }),
      });
      showToast(tt('seller.announcements.activeEndSaved'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const cancelScheduled = async (a: Announcement) => {
    setBusy(true);
    try {
      await api(`seller/announcements/${a.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: a.version }),
      });
      showToast(tt('seller.announcements.cancelledDone'));
      if (editing?.id === a.id) setEditing(null);
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async (a: Announcement) => {
    const value = duplicateStarts[a.id];
    if (!value) {
      showToast(tt('seller.announcements.duplicateStartRequired'), true);
      return;
    }
    if (!window.confirm(tt('seller.announcements.duplicateConfirm'))) return;
    setBusy(true);
    try {
      await api(`seller/announcements/${a.id}/duplicate`, {
        method: 'POST',
        body: JSON.stringify({
          startsAt: new Date(value).toISOString(),
        }),
      });
      showToast(tt('seller.announcements.duplicatedDone'));
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const stopAll = async () => {
    if (!window.confirm(tt('seller.announcements.stopAllConfirm'))) return;
    setBusy(true);
    try {
      await api('seller/announcements/stop-all', {
        method: 'POST',
        body: JSON.stringify({ reason: stopReason.trim() }),
      });
      showToast(tt('seller.announcements.stopAllDone'));
      setStopReason('');
      await load();
    } catch (e) {
      showToast(e instanceof Error ? e.message
        : tt('seller.announcements.failed'), true);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (a: Announcement) => {
    setEditing(a);
    const days = Math.max(1, Math.round(
      (Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 86400_000));
    setForm({
      titleAr: a.titleAr, titleEn: a.titleEn ?? '',
      bodyAr: a.bodyAr, bodyEn: a.bodyEn ?? '',
      durationDays: String(days), startsAt: '',
    });
  };

  if (error) return <section className="panel"><p>{error}</p></section>;
  if (!items) {
    return (
      <section className="panel" aria-busy="true">
        <p>{tt('seller.announcements.loading')}</p>
      </section>
    );
  }
  const field = (
    key: keyof typeof form, label: string, area = false,
  ) => (
    <label>
      {tt(label)}
      {area ? (
        <textarea
          value={form[key]}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      ) : (
        <input
          value={form[key]}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
      )}
    </label>
  );
  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('seller.announcements.title')}</h2>
      <p className="muted">{tt('seller.announcements.intro')}</p>
      {field('titleAr', 'seller.announcements.titleAr')}
      {field('titleEn', 'seller.announcements.titleEn')}
      {field('bodyAr', 'seller.announcements.bodyAr', true)}
      {field('bodyEn', 'seller.announcements.bodyEn', true)}
      <label>
        {tt('seller.announcements.days')}
        <input
          type="number" min={1} max={14} value={form.durationDays}
          onChange={(e) => setForm(
            { ...form, durationDays: e.target.value })}
        />
      </label>
      <label>
        {tt('seller.announcements.startsAt')}
        <input
          type="datetime-local" value={form.startsAt}
          onChange={(e) => setForm(
            { ...form, startsAt: e.target.value })}
        />
      </label>
      <button
        className="btn btn-gold" disabled={busy}
        onClick={() => void publish()}
      >
        {tt(editing
          ? 'seller.announcements.saveEdit'
          : 'seller.announcements.publish')}
      </button>
      {editing ? (
        <button
          className="btn ghost small" disabled={busy}
          onClick={() => setEditing(null)}
        >
          {tt('seller.announcements.cancelEdit')}
        </button>
      ) : null}
      <div className="card">
        <p className="muted">{tt('seller.announcements.stopAllNote')}</p>
        <label>
          {tt('seller.announcements.stopAllReason')}
          <input
            value={stopReason}
            onChange={(e) => setStopReason(e.target.value)}
          />
        </label>
        <button
          className="btn ghost small"
          disabled={busy || stopReason.trim().length < 3}
          onClick={() => void stopAll()}
        >
          {tt('seller.announcements.stopAll')}
        </button>
      </div>
      {items.length === 0
        ? <p className="muted">{tt('seller.announcements.empty')}</p>
        : items.map((a) => (
          <article key={a.id} className="card">
            <h3>{dataText(a.titleAr, a.titleEn ?? undefined)}</h3>
            <p>{dataText(a.bodyAr, a.bodyEn ?? undefined)}</p>
            <p className="muted">
              {tt(STATE_KEY[a.status] ?? 'seller.announcements.active')}
              {a.status === 'scheduled'
                ? ` · ${tt('seller.announcements.starts')} ${formatDate(a.startsAt)}`
                : ''}
              {' · '}{formatDate(a.endsAt)}
              {' · '}{a.followerCount}{' '}
              {tt('seller.announcements.followers')}
            </p>
            {a.status === 'scheduled' ? (
              <>
                <button
                  className="btn ghost small" disabled={busy}
                  onClick={() => startEdit(a)}
                >
                  {tt('seller.announcements.editScheduled')}
                </button>
                <button
                  className="btn ghost small" disabled={busy}
                  onClick={() => void cancelScheduled(a)}
                >
                  {tt('seller.announcements.cancelScheduled')}
                </button>
              </>
            ) : null}
            {['ended', 'cancelled', 'expired'].includes(a.status) ? (
              <>
                <label>
                  {tt('seller.announcements.duplicateStartsAt')}
                  <input
                    type="datetime-local"
                    value={duplicateStarts[a.id] ?? ''}
                    onChange={(e) => setDuplicateStarts(
                      { ...duplicateStarts, [a.id]: e.target.value })}
                  />
                </label>
                <p className="muted">
                  {tt('seller.announcements.duplicateNote')}
                </p>
                <button
                  className="btn ghost small"
                  disabled={busy || !duplicateStarts[a.id]}
                  onClick={() => void duplicate(a)}
                >
                  {tt('seller.announcements.duplicate')}
                </button>
              </>
            ) : null}
            {a.status === 'active' ? (
              <>
                <label>
                  {tt('seller.announcements.activeEndAt')}
                  <input
                    type="datetime-local"
                    value={activeEnds[a.id] ?? ''}
                    onChange={(e) => setActiveEnds(
                      { ...activeEnds, [a.id]: e.target.value })}
                  />
                </label>
                <p className="muted">
                  {tt('seller.announcements.activeEndNote')}
                </p>
                <button
                  className="btn ghost small"
                  disabled={busy || !activeEnds[a.id]}
                  onClick={() => void adjustActiveEnd(a)}
                >
                  {tt('seller.announcements.adjustActiveEnd')}
                </button>
                <button
                  className="btn ghost small" disabled={busy}
                  onClick={() => void end(a)}
                >
                  {tt('seller.announcements.end')}
                </button>
              </>
            ) : null}
          </article>
        ))}
    </section>
  );
}
