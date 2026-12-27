import { Injectable } from '@nestjs/common';
import { ShipmentStatus } from './delivery.types';

/**
 * Delivery Adapter: واجهة موحدة لأي مزوّد توصيل.
 * التنفيذ الحالي يدوي داخلي (مندوبون تابعون للمنصة تعيّنهم الإدارة).
 * ربط شركة حقيقية لاحقاً = تنفيذ جديد لهذه الواجهة + حساب تجاري وعقد
 * ومفاتيح ووثائق API رسمية وWebhooks موقعة من الشركة — لا يُخترع أي منها.
 */
export interface CreateShipmentInput {
  orderId: string;
  orderNumber: string;
  governorateCode: string;
  districtCode: string;
  codDueYer: number;
}

export interface ProviderShipmentRef {
  providerCode: string;
  providerRef: string;
  isDemoProvider: boolean;
  initialStatus: ShipmentStatus;
}

export interface DeliveryProvider {
  readonly code: string;
  readonly isDemo: boolean;
  createShipment(input: CreateShipmentInput): Promise<ProviderShipmentRef>;
  cancelShipment(providerRef: string): Promise<void>;
  track(providerRef: string): Promise<{ status: ShipmentStatus; isDemo: boolean }>;
}

/** المزوّد اليدوي الحالي: التعيين والحالات والتحصيل داخل المنصة نفسها. */
@Injectable()
export class ManualDeliveryProvider implements DeliveryProvider {
  readonly code = 'manual';
  readonly isDemo = false;

  async createShipment(input: CreateShipmentInput): Promise<ProviderShipmentRef> {
    return {
      providerCode: this.code,
      providerRef: `manual-${input.orderNumber}`,
      isDemoProvider: false,
      initialStatus: 'assigned',
    };
  }

  async cancelShipment(): Promise<void> {
    // لا نظام خارجي يُلغى عنده؛ الإلغاء حالة داخلية في خدمة التوصيل.
  }

  async track(): Promise<{ status: ShipmentStatus; isDemo: boolean }> {
    return { status: 'assigned', isDemo: false };
  }
}

/**
 * Mock شركة خارجية موسوم صراحة للاختبار/التطوير فقط — ليس شركة حقيقية
 * ولا يُستخدم افتراضياً ولا يدّعي أي ربط فعلي.
 */
@Injectable()
export class MockExternalDeliveryProvider implements DeliveryProvider {
  readonly code = 'mock-external-demo';
  readonly isDemo = true;

  async createShipment(input: CreateShipmentInput): Promise<ProviderShipmentRef> {
    return {
      providerCode: this.code,
      providerRef: `DEMO-EXT-${input.orderNumber}`,
      isDemoProvider: true,
      initialStatus: 'assigned',
    };
  }

  async cancelShipment(): Promise<void> {}

  async track(): Promise<{ status: ShipmentStatus; isDemo: boolean }> {
    return { status: 'assigned', isDemo: true };
  }
}

export const DELIVERY_PROVIDER = 'DELIVERY_PROVIDER';
