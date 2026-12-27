import { describe, expect, it } from 'vitest';
import {
  enqueueAction, isQueueableActionType, parseCatalogSnapshot, parseQueue,
  queueBelongsToOwner, staleSnapshotLabel, toCatalogSnapshot,
  type OfflineAction,
} from './offline';

/** الدفعة 27: قائمة عدم اتصال آمنة ولقطة كتالوج عامة موسومة. */
const action = (partial: Partial<OfflineAction>): OfflineAction => ({
  key: 'pwa-test-1',
  type: 'favorite.add',
  productId: 'p1',
  queuedAt: '2026-12-19T20:00:00.000Z',
  ...partial,
});

describe('offline queue store', () => {
  it('القائمة البيضاء مفضلة وسلة فقط وترفض إتماماً ودفعاً وتحصيلاً', () => {
    expect(isQueueableActionType('favorite.add')).toBe(true);
    expect(isQueueableActionType('cart.add')).toBe(true);
    for (const type of ['checkout', 'payment.receipt', 'cod.collect', 'order.cancel']) {
      expect(isQueueableActionType(type)).toBe(false);
      expect(enqueueAction([], action({ type: type as never }))).toEqual([]);
    }
  });

  it('إجراء أحدث لنفس الهدف يحل محل الأقدم وكمية السلة تتراكم بمفتاح واحد', () => {
    let queue = enqueueAction([], action({ key: 'k1', type: 'favorite.add' }));
    queue = enqueueAction(queue, action({ key: 'k2', type: 'favorite.remove' }));
    expect(queue).toHaveLength(1);
    expect(queue[0].type).toBe('favorite.remove');

    let cart = enqueueAction([], action({
      key: 'c1', type: 'cart.add', variantId: 'v1', quantity: 2, expectedUnitPriceYer: 100,
    }));
    cart = enqueueAction(cart, action({
      key: 'c2', type: 'cart.add', variantId: 'v1', quantity: 3, expectedUnitPriceYer: 100,
    }));
    expect(cart).toHaveLength(1);
    expect(cart[0].key).toBe('c1');
    expect(cart[0].quantity).toBe(5);
  });

  it('تحليل قائمة تالفة أو بأنواع ممنوعة يُصفّى بأمان', () => {
    expect(parseQueue(null)).toEqual([]);
    expect(parseQueue('not-json')).toEqual([]);
    const raw = JSON.stringify([
      action({ key: 'ok' }),
      action({ key: 'bad', type: 'checkout' as never }),
      { nope: true },
    ]);
    expect(parseQueue(raw).map((a) => a.key)).toEqual(['ok']);
  });

  it('لقطة الكتالوج حقول عامة فقط بلا صور موقعة وموسومة بتوقيت وتحذير', () => {
    const snapshot = toCatalogSnapshot([{
      id: 'p1', slug: 'honey', nameAr: 'عسل', priceYer: 10000, isDemo: true,
      sellerId: 's1', categoryId: 'c1',
      variants: [{ id: 'v1', nameAr: 'صغير', priceDeltaYer: 0, stock: 3 }],
    }], '2026-12-19T20:00:00.000Z');
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('storageKey');
    expect(serialized).not.toContain('signature');
    expect(serialized).not.toContain('phone');
    expect(parseCatalogSnapshot(serialized)?.savedAt).toBe('2026-12-19T20:00:00.000Z');
    expect(parseCatalogSnapshot('{}')).toBeNull();
    expect(staleSnapshotLabel(snapshot.savedAt)).toContain('قديمة');
    expect(staleSnapshotLabel(snapshot.savedAt)).toContain('يُحسمان خادمياً');
  });

  it('إجراءات مالك سابق لا تُزامَن تحت حساب جديد', () => {
    expect(queueBelongsToOwner('user-1', 'user-1')).toBe(true);
    expect(queueBelongsToOwner('user-1', 'user-2')).toBe(false);
    expect(queueBelongsToOwner(null, 'user-1')).toBe(false);
    expect(queueBelongsToOwner('user-1', null)).toBe(false);
  });
});
