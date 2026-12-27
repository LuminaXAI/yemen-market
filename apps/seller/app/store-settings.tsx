'use client';
import { useLanguage } from './language-client';
import { tt, dataText } from '@/lib/i18n';
import { useCallback, useEffect, useState } from 'react';
import {
  adenLocalInputToIso, apiErrorMessage, CLOSURE_STATE_LABEL, dateTime,
  isoToAdenLocalInput, type StoreClosureView,
} from '@/lib/logic';

/**
 * الدفعة 55: إعدادات متجر البائع — إغلاق مؤقت/وضع إجازة فوري
 * أو مجدول بتوقيت عدن، مع إلغاء مجدول وإنهاء مبكر وسجل.
 * عبر BFF البائع (seller/ مسموحة) بلا رموز جلسة؛ الفرض
 * والتحقق والعزل خادمياً في API.
 */
export default function StoreSettings(
  { say }: { say: (m: string, e?: boolean) => void },
) {
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل
  const [view, setView] = useState<StoreClosureView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'now' | 'scheduled'>('now');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [messageAr, setMessageAr] = useState('');
  const [messageEn, setMessageEn] = useState('');
  const [editing, setEditing] = useState(false);
  const [editingActive, setEditingActive] = useState(false);
  const [duplicateStarts, setDuplicateStarts] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await fetch('/api/seller/store-closure');
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      setView(b.data as StoreClosureView);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('seller.storeSettings.loadFailed'));
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const call = async (path: string, body: object, doneKey: string, method = 'POST') => {
    setBusy(true);
    try {
      const r = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(apiErrorMessage(b));
      say(tt(doneKey));
      await load();
      return true;
    } catch (e) {
      say(e instanceof Error ? e.message : tt('seller.storeSettings.failed'), true);
      return false;
    } finally { setBusy(false); }
  };

  const submit = async () => {
    const endsIso = endsAt ? adenLocalInputToIso(endsAt) : null;
    if (!endsIso) { say(tt('seller.storeSettings.endRequired'), true); return; }
    let startsIso: string | undefined;
    if (mode === 'scheduled') {
      startsIso = startsAt ? adenLocalInputToIso(startsAt) ?? undefined : undefined;
      if (!startsIso) { say(tt('seller.storeSettings.startRequired'), true); return; }
    }
    const ok = await call('/api/seller/store-closure', {
      ...(startsIso ? { startsAt: startsIso } : {}),
      endsAt: endsIso,
      ...(messageAr.trim() ? { messageAr: messageAr.trim() } : {}),
      ...(messageEn.trim() ? { messageEn: messageEn.trim() } : {}),
      idempotencyKey: `seller-closure-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    }, 'seller.storeSettings.saved');
    if (ok) { setMessageAr(''); setMessageEn(''); }
  };

  // الدفعة 81: تعديل إغلاق مجدول قبل بدئه بالنموذج نفسه.
  const startEdit = () => {
    if (!current || current.state !== 'scheduled') return;
    setStartsAt(isoToAdenLocalInput(current.startsAt));
    setEndsAt(isoToAdenLocalInput(current.endsAt));
    setMessageAr(current.messageAr ?? '');
    setMessageEn(current.messageEn ?? '');
    setEditing(true);
  };
  const submitEdit = async () => {
    if (!current) return;
    const startsIso = startsAt ? adenLocalInputToIso(startsAt) : null;
    const endsIso = endsAt ? adenLocalInputToIso(endsAt) : null;
    if (!startsIso) { say(tt('seller.storeSettings.startRequired'), true); return; }
    if (!endsIso) { say(tt('seller.storeSettings.endRequired'), true); return; }
    const ok = await call(`/api/seller/store-closure/${current.id}`, {
      startsAt: startsIso,
      endsAt: endsIso,
      messageAr: messageAr.trim() || null,
      messageEn: messageEn.trim() || null,
      expectedVersion: current.version,
    }, 'seller.storeSettings.editSaved', 'PATCH');
    if (ok) setEditing(false);
  };

  // الدفعة 82: تمديد/تقصير نهاية إغلاق نشط دون إنهائه.
  const startAdjustActive = () => {
    if (!current || current.state !== 'active') return;
    setEndsAt(isoToAdenLocalInput(current.endsAt));
    setMessageAr(current.messageAr ?? '');
    setMessageEn(current.messageEn ?? '');
    setEditingActive(true);
  };
  const submitAdjustActive = async () => {
    if (!current) return;
    const endsIso = endsAt ? adenLocalInputToIso(endsAt) : null;
    if (!endsIso) { say(tt('seller.storeSettings.endRequired'), true); return; }
    const ok = await call(`/api/seller/store-closure/${current.id}/active-end`, {
      endsAt: endsIso,
      messageAr: messageAr.trim() || null,
      messageEn: messageEn.trim() || null,
      expectedVersion: current.version,
    }, 'seller.storeSettings.activeEndSaved', 'PATCH');
    if (ok) setEditingActive(false);
  };

  if (loading) {
    return <div className="panel state" role="status" aria-busy="true">{tt('seller.storeSettings.loading')}</div>;
  }
  if (error || !view) {
    return (
      <div className="panel state" role="alert">
        <p>{error || tt('seller.storeSettings.loadFailed')}</p>
        <button type="button" className="btn" onClick={() => void load()}>
          {tt('seller.app.retry')}</button>
      </div>
    );
  }

  const current = view.current;
  return (
    <section className="panel" style={{ marginTop: 22 }}>
      <h2>{tt('seller.storeSettings.title')}</h2>
      <p className="seller">{tt('seller.storeSettings.intro')}</p>

      <div className={current?.state === 'active' ? 'alert-box' : 'panel'} role="status" style={{ marginTop: 14 }}>
        {!current && <p>{tt('seller.storeSettings.open')}</p>}
        {current?.state === 'active' && (
          <p>{tt('seller.storeSettings.activeUntil', { v0: dateTime(current.endsAt) })}
            {dataText(current.messageAr, current.messageEn)
              ? ` — ${dataText(current.messageAr, current.messageEn)}` : ''}</p>
        )}
        {current?.state === 'scheduled' && (
          <p>{tt('seller.storeSettings.scheduledWindow', {
            v0: dateTime(current.startsAt), v1: dateTime(current.endsAt),
          })}
            {dataText(current.messageAr, current.messageEn)
              ? ` — ${dataText(current.messageAr, current.messageEn)}` : ''}</p>
        )}
        {current?.state === 'active' && (
          <button type="button" className="btn" disabled={busy}
            onClick={() => void call(
              `/api/seller/store-closure/${current.id}/end`,
              { expectedVersion: current.version },
              'seller.storeSettings.ended',
            )}>
            {tt('seller.storeSettings.endNow')}</button>
        )}
        {current?.state === 'active' && !editingActive && (
          <button type="button" className="btn" disabled={busy}
            onClick={startAdjustActive}>
            {tt('seller.storeSettings.adjustActiveEnd')}</button>
        )}
        {current?.state === 'scheduled' && !editing && (
          <button type="button" className="btn" disabled={busy}
            onClick={startEdit}>
            {tt('seller.storeSettings.editScheduled')}</button>
        )}
        {current?.state === 'scheduled' && (
          <button type="button" className="btn" disabled={busy}
            onClick={() => void call(
              `/api/seller/store-closure/${current.id}/cancel`,
              { expectedVersion: current.version },
              'seller.storeSettings.cancelled',
            )}>
            {tt('seller.storeSettings.cancelScheduled')}</button>
        )}
      </div>

      {!current && (
        <>
          <div className="filters" style={{ marginTop: 18 }}>
            <label>{tt('seller.storeSettings.mode')}
              <select value={mode} onChange={(e) => setMode(e.target.value as 'now' | 'scheduled')}>
                <option value="now">{tt('seller.storeSettings.modeNow')}</option>
                <option value="scheduled">{tt('seller.storeSettings.modeScheduled')}</option>
              </select></label>
            {mode === 'scheduled' && (
              <label>{tt('seller.storeSettings.startsAt')}
                <input type="datetime-local" value={startsAt}
                  min={isoToAdenLocalInput(view.serverNow)}
                  onChange={(e) => setStartsAt(e.target.value)} /></label>
            )}
            <label>{tt('seller.storeSettings.endsAt')}
              <input type="datetime-local" value={endsAt}
                min={isoToAdenLocalInput(view.serverNow)}
                onChange={(e) => setEndsAt(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageAr')}
              <input value={messageAr} maxLength={300}
                placeholder={tt('seller.storeSettings.messagePlaceholderAr')}
                onChange={(e) => setMessageAr(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageEn')}
              <input value={messageEn} maxLength={300} dir="ltr"
                placeholder="Short break, back soon"
                onChange={(e) => setMessageEn(e.target.value)} /></label>
          </div>
          <p className="seller">{tt('seller.storeSettings.limits')}</p>
          <button type="button" className="btn btn-gold" disabled={busy}
            onClick={() => void submit()}>
            {tt('seller.storeSettings.submit')}</button>
        </>
      )}

      {editing && current?.state === 'scheduled' && (
        <>
          <div className="filters" style={{ marginTop: 18 }}>
            <label>{tt('seller.storeSettings.startsAt')}
              <input type="datetime-local" value={startsAt}
                min={isoToAdenLocalInput(view.serverNow)}
                onChange={(e) => setStartsAt(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.endsAt')}
              <input type="datetime-local" value={endsAt}
                min={isoToAdenLocalInput(view.serverNow)}
                onChange={(e) => setEndsAt(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageAr')}
              <input value={messageAr} maxLength={300}
                placeholder={tt('seller.storeSettings.messagePlaceholderAr')}
                onChange={(e) => setMessageAr(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageEn')}
              <input value={messageEn} maxLength={300} dir="ltr"
                placeholder="Short break, back soon"
                onChange={(e) => setMessageEn(e.target.value)} /></label>
          </div>
          <p className="seller">{tt('seller.storeSettings.limits')}</p>
          <button type="button" className="btn btn-gold" disabled={busy}
            onClick={() => void submitEdit()}>
            {tt('seller.storeSettings.saveEdit')}</button>
          <button type="button" className="btn" disabled={busy}
            onClick={() => setEditing(false)}>
            {tt('seller.storeSettings.cancelEdit')}</button>
        </>
      )}

      {editingActive && current?.state === 'active' && (
        <>
          <div className="filters" style={{ marginTop: 18 }}>
            <label>{tt('seller.storeSettings.endsAt')}
              <input type="datetime-local" value={endsAt}
                min={isoToAdenLocalInput(view.serverNow)}
                onChange={(e) => setEndsAt(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageAr')}
              <input value={messageAr} maxLength={300}
                placeholder={tt('seller.storeSettings.messagePlaceholderAr')}
                onChange={(e) => setMessageAr(e.target.value)} /></label>
            <label>{tt('seller.storeSettings.messageEn')}
              <input value={messageEn} maxLength={300} dir="ltr"
                placeholder="Short break, back soon"
                onChange={(e) => setMessageEn(e.target.value)} /></label>
          </div>
          <p className="seller">{tt('seller.storeSettings.activeEndNote')}</p>
          <button type="button" className="btn btn-gold" disabled={busy}
            onClick={() => void submitAdjustActive()}>
            {tt('seller.storeSettings.saveActiveEnd')}</button>
          <button type="button" className="btn" disabled={busy}
            onClick={() => setEditingActive(false)}>
            {tt('seller.storeSettings.cancelEdit')}</button>
        </>
      )}

      <h3 style={{ marginTop: 24 }}>{tt('seller.storeSettings.history')}</h3>
      {view.closures.length === 0
        ? <p className="seller">{tt('seller.storeSettings.noHistory')}</p>
        : (
          <ul>
            {view.closures.map((closure) => (
              <li key={closure.id}>
                <b>{CLOSURE_STATE_LABEL[closure.state] ?? closure.state}</b>
                {' · '}{tt('seller.storeSettings.window', {
                  v0: dateTime(closure.startsAt),
                  v1: dateTime(closure.effectiveEndsAt),
                })}
                {dataText(closure.messageAr, closure.messageEn)
                  ? ` — ${dataText(closure.messageAr, closure.messageEn)}` : ''}
                {(closure.state === 'ended' || closure.state === 'cancelled') && (
                  <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6, alignItems: 'end' }}>
                    <label>{tt('seller.storeSettings.duplicateStartsAt')}
                      <input type="datetime-local"
                        aria-label={tt('seller.storeSettings.duplicateStartsAt')}
                        value={duplicateStarts[closure.id] ?? ''}
                        onChange={(e) => setDuplicateStarts({
                          ...duplicateStarts, [closure.id]: e.target.value,
                        })} />
                    </label>
                    <button type="button" className="btn btn-sm" disabled={busy}
                      title={tt('seller.storeSettings.duplicateNote')}
                      onClick={() => {
                        const value = duplicateStarts[closure.id];
                        const startsIso = value ? adenLocalInputToIso(value) : null;
                        if (!startsIso) {
                          say(tt('seller.storeSettings.duplicateStartRequired'), true);
                          return;
                        }
                        if (!window.confirm(tt('seller.storeSettings.duplicateConfirm'))) return;
                        void call(
                          `/api/seller/store-closure/${closure.id}/duplicate`,
                          { startsAt: startsIso },
                          'seller.storeSettings.duplicatedDone',
                        );
                      }}>{tt('seller.storeSettings.duplicate')}</button>
                    <span className="seller">{tt('seller.storeSettings.duplicateNote')}</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
