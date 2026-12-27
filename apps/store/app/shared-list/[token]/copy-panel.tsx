'use client';
import { tt, dataText } from '@/lib/i18n';
import { useEffect, useRef, useState } from 'react';
import {
  apiErrorMessage, savedListAddStatusLabel, savedListDisplayName,
  savedListReasonLabel,
  type SavedListsOverview, type SharedListCopyResult,
} from '@/lib/logic';
import { useLanguage } from '../../language-client';

/**
 * الدفعة 63: نسخ أسطر رابط مشاركة إلى قائمة الناسخ المسجل
 * (جديدة أو يملكها) عبر BFF، بنتيجة صريحة لكل سطر. الزائر
 * يرى دعوة تسجيل دخول فقط، ولا جلسة تُسرَّب لمعاينة الرابط.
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

export default function SharedListCopyPanel(
  { token, suggestedName }: { token: string; suggestedName: string },
) {
  useLanguage();
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [mine, setMine] = useState<SavedListsOverview | null>(null);
  const [newName, setNewName] = useState(suggestedName);
  const [targetId, setTargetId] = useState('');
  const [result, setResult] = useState<SharedListCopyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const copyKeys = useRef<Record<string, string>>({});

  useEffect(() => {
    void (async () => {
      try {
        await api('auth/me');
        setSignedIn(true);
        const r = await api<{ data: SavedListsOverview }>('customer/saved-lists');
        setMine(r.data);
      } catch {
        setSignedIn(false);
      }
    })();
  }, []);

  async function copy(body: Record<string, string>, scope: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    if (!copyKeys.current[scope]) {
      copyKeys.current[scope] =
        `shared-copy-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }
    try {
      const r = await api<{ data: SharedListCopyResult }>(
        `customer/shared-saved-lists/${encodeURIComponent(token)}/copy`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...body, idempotencyKey: copyKeys.current[scope],
          }),
        },
      );
      delete copyKeys.current[scope];
      setResult(r.data);
      const overview = await api<{ data: SavedListsOverview }>(
        'customer/saved-lists',
      ).catch(() => null);
      if (overview) setMine(overview.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : tt('store.savedLists.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: 24 }}>
      <h2>{tt('store.savedLists.shared.copyTitle')}</h2>
      <p className="seller">{tt('store.savedLists.shared.copyNote')}</p>
      {error && <p className="stock-low" role="alert">⚠️ {error}</p>}
      {signedIn === false && (
        <a className="btn" href="/?view=savedLists">
          {tt('store.savedLists.shared.signIn')}
        </a>
      )}
      {signedIn && (
        <>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              if (newName.trim()) {
                void copy({ newListName: newName.trim() }, `new:${newName.trim()}`);
              }
            }}
          >
            <label className="field" style={{ flex: 1 }}>
              {tt('store.savedLists.shared.newListName')}
              <input
                value={newName} maxLength={60}
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <button className="btn" type="submit" disabled={busy || !newName.trim()}>
              {busy
                ? tt('store.savedLists.shared.copying')
                : tt('store.savedLists.shared.copyToNew')}
            </button>
          </form>
          {mine && mine.lists.length > 0 && (
            <div className="row" style={{ marginTop: 12 }}>
              <select
                aria-label={tt('store.savedLists.shared.chooseMine')}
                value={targetId} disabled={busy}
                onChange={(e) => setTargetId(e.target.value)}
              >
                <option value="">{tt('store.savedLists.shared.chooseMine')}</option>
                {mine.lists.map((list) => (
                  <option key={list.id} value={list.id}>
                    {savedListDisplayName(list)}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-ghost" disabled={busy || !targetId}
                onClick={() => void copy({ targetListId: targetId }, `mine:${targetId}`)}
              >
                {busy
                  ? tt('store.savedLists.shared.copying')
                  : tt('store.savedLists.shared.copyToMine')}
              </button>
            </div>
          )}
        </>
      )}
      {result && (
        <div style={{ marginTop: 14 }} role="status">
          <b>{tt('store.savedLists.shared.resultTitle')}</b>
          <p className="seller">{tt('store.savedLists.shared.summary', {
            v0: String(result.summary.addedUnits),
            v1: String(result.summary.requestedUnits),
            v2: String(result.summary.addedLines),
            v3: String(result.summary.partialLines),
            v4: String(result.summary.skippedLines),
          })}</p>
          {result.replayed && (
            <p className="seller">{tt('store.savedLists.replayed')}</p>
          )}
          {result.items.map((item) => (
            <div key={`${item.productId}-${item.variantId}`} className="seller">
              <b>{dataText(item.productNameAr, item.productNameEn)}</b>
              {' · '}<b>{savedListAddStatusLabel(item.status)}</b>
              {' · '}{tt('store.savedLists.shared.quantities', {
                v0: String(item.addedQuantity),
                v1: String(item.requestedQuantity),
                v2: String(item.targetQuantityAfter),
              })}
              {item.reasons.length > 0 && (
                <span> — {item.reasons.map(savedListReasonLabel).join('؛ ')}</span>
              )}
            </div>
          ))}
          <a className="btn btn-sm" href="/?view=savedLists" style={{ marginTop: 10 }}>
            {tt('store.savedLists.shared.goMine')}
          </a>
        </div>
      )}
    </section>
  );
}
