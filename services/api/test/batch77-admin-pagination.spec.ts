import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = { customer: '770000001', admin: '770000004' };
const N = 520;
describe('Admin server pagination beyond 500 (batch 77)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const tokens: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role: string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone: string): Promise<string> {
    const req = await http().post('/auth/otp/request')
      .send({ phone }).expect(200);
    const verify = await http().post('/auth/otp/verify')
      .send({ phone, code: req.body.data.devOtp }).expect(200);
    return verify.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.AUTH_DEV_OTP_EXPOSE = 'true';
    process.env.NODE_ENV = 'test';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.DIRECT_URL! }),
    });
    for (const [role, phone] of Object.entries(PHONES)) {
      tokens[role] = await login(phone);
    }
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const get = (path: string) => http().get(path).set(as('admin'));

  async function seedClosures() {
    const now = Date.now();
    const rows = Array.from({ length: N }, (_, i) => {
      const kind = i % 4;
      const base = {
        id: `closure-b77-${i}`, sellerId: 'seller-alnoor-demo',
        messageAr: 'إغلاق تجريبي موسوم لاختبار الترقيم',
        createdByUserId: 'user-demo-seller', isDemo: undefined,
      };
      if (kind === 0) return { ...base,
        startsAt: new Date(now + 86400_000),
        endsAt: new Date(now + 2 * 86400_000) };
      if (kind === 1) return { ...base,
        startsAt: new Date(now - 3600_000),
        endsAt: new Date(now + 3600_000) };
      if (kind === 2) return { ...base,
        startsAt: new Date(now - 2 * 86400_000),
        endsAt: new Date(now - 86400_000) };
      return { ...base,
        startsAt: new Date(now + 86400_000),
        endsAt: new Date(now + 2 * 86400_000),
        cancelledAt: new Date(now) };
    }).map(({ isDemo, ...r }) => r);
    await prisma.sellerClosure.createMany({ data: rows });
  }
  async function seedDrivers() {
    const base = Date.parse('2026-01-01T00:00:00Z');
    await prisma.user.createMany({
      data: Array.from({ length: N }, (_, i) => ({
        id: `user-b77-driver-${i}`,
        phone: `+96777${String(1000000 + i)}`,
        nameAr: `سائق تجريبي موسوم ${i}`, role: 'driver',
        isDemo: true,
        createdAt: new Date(base + i * 1000),
        updatedAt: new Date(base + i * 1000),
      })),
    });
    await prisma.driverAvailability.createMany({
      data: Array.from({ length: N }, (_, i) => i)
        .filter((i) => i % 13 >= 5)
        .map((i) => ({
          driverUserId: `user-b77-driver-${i}`,
          status: i % 2 === 0 ? 'available' : 'unavailable',
          unavailableUntil: i % 2 === 0
            ? null : new Date(Date.now() + 86400_000),
        })),
    });
  }
  async function seedAnnouncements() {
    const now = Date.now();
    const rows = Array.from({ length: N }, (_, i) => {
      const kind = i % 5;
      const base = {
        id: `ann-b77-${i}`, sellerId: 'seller-alnoor-demo',
        titleAr: `إعلان تجريبي موسوم ${i}`,
        bodyAr: 'نص إعلان تجريبي لاختبار الترقيم الخادمي',
        createdAt: new Date(now - (N - i) * 1000),
        updatedAt: new Date(now - (N - i) * 1000),
      };
      if (kind === 0) return { ...base, status: 'published',
        startsAt: new Date(now - 3600_000),
        endsAt: new Date(now + 86400_000), notifiedAt: new Date(now) };
      if (kind === 1) return { ...base, status: 'published',
        startsAt: new Date(now + 86400_000),
        endsAt: new Date(now + 2 * 86400_000) };
      if (kind === 2) return { ...base, status: 'published',
        startsAt: new Date(now - 2 * 86400_000),
        endsAt: new Date(now - 86400_000), notifiedAt: new Date(now) };
      if (kind === 3) return { ...base, status: 'ended',
        startsAt: new Date(now - 86400_000),
        endsAt: new Date(now + 86400_000),
        endedAt: new Date(now), notifiedAt: new Date(now) };
      return { ...base, status: 'hidden',
        startsAt: new Date(now - 86400_000),
        endsAt: new Date(now + 86400_000),
        endedAt: new Date(now), hiddenReason: 'سبب إخفاء تجريبي',
        notifiedAt: new Date(now) };
    });
    await prisma.sellerAnnouncement.createMany({ data: rows });
  }

  it('closures: pages beyond 500, counts and filters consistent', async () => {
    await seedClosures();
    const first = await get('/admin/store-closures?page=1&pageSize=50')
      .expect(200);
    expect(first.body.data.total).toBe(N);
    expect(first.body.data.totalPages).toBe(11);
    expect(first.body.data.maxPageSize).toBe(100);
    expect(first.body.data.counts).toEqual({
      scheduled: 130, active: 130, ended: 130, cancelled: 130,
      total: N,
    });
    const last = await get('/admin/store-closures?page=11&pageSize=50')
      .expect(200);
    expect(last.body.data.items).toHaveLength(20);
    const firstIds = new Set(first.body.data.items.map(
      (x: { id: string }) => x.id));
    for (const item of last.body.data.items) {
      expect(firstIds.has(item.id)).toBe(false);
    }
    for (const state of ['scheduled', 'active', 'ended', 'cancelled']) {
      const filtered = await get(
        `/admin/store-closures?state=${state}&page=3&pageSize=50`)
        .expect(200);
      expect(filtered.body.data.total).toBe(130);
      expect(filtered.body.data.items).toHaveLength(30);
      for (const item of filtered.body.data.items) {
        expect(item.state).toBe(state);
      }
      expect(filtered.body.data.counts[state]).toBe(130);
    }
  });

  it('drivers: pages beyond 500, no phones, counts consistent', async () => {
    await seedDrivers();
    const first = await get('/admin/drivers/availability?page=1&pageSize=50')
      .expect(200);
    // 520 مزروعاً + سائقان مزروعان أصلاً غير معلنين.
    expect(first.body.data.total).toBe(N + 2);
    expect(first.body.data.totalPages).toBe(11);
    const counts = first.body.data.counts;
    expect(counts.available + counts.unavailable + counts.unknown)
      .toBe(N + 2);
    expect(counts.unknown).toBeGreaterThanOrEqual(202);
    expect(JSON.stringify(first.body)).not.toContain('+96777');
    const last = await get(
      '/admin/drivers/availability?page=11&pageSize=50').expect(200);
    expect(last.body.data.items).toHaveLength(22);
    const firstIds = new Set(first.body.data.items.map(
      (x: { driverUserId: string }) => x.driverUserId));
    for (const item of last.body.data.items) {
      expect(firstIds.has(item.driverUserId)).toBe(false);
    }
    for (const status of ['available', 'unavailable', 'unknown']) {
      const filtered = await get(
        `/admin/drivers/availability?status=${status}&page=1&pageSize=100`)
        .expect(200);
      expect(filtered.body.data.total).toBe(counts[status]);
      for (const item of filtered.body.data.items) {
        expect(item.availability.status).toBe(status);
      }
    }
  });

  it('announcements: pages beyond 500, counts consistent', async () => {
    await seedAnnouncements();
    const first = await get('/admin/seller-announcements?page=1&pageSize=50')
      .expect(200);
    expect(first.body.data.total).toBe(N);
    expect(first.body.data.totalPages).toBe(11);
    expect(first.body.data.counts).toEqual({
      active: 104, scheduled: 104, expired: 104, ended: 104,
      hidden: 104, cancelled: 0,
    });
    const last = await get('/admin/seller-announcements?page=11&pageSize=50')
      .expect(200);
    expect(last.body.data.items).toHaveLength(20);
    for (const status of
      ['active', 'scheduled', 'expired', 'ended', 'hidden']) {
      const filtered = await get(
        `/admin/seller-announcements?status=${status}&page=3&pageSize=50`)
        .expect(200);
      expect(filtered.body.data.total).toBe(104);
      expect(filtered.body.data.items).toHaveLength(4);
      for (const item of filtered.body.data.items) {
        expect(item.status).toBe(status);
      }
    }
  });

  it('strict pagination and permission isolation', async () => {
    const paths = [
      '/admin/store-closures', '/admin/drivers/availability',
      '/admin/seller-announcements',
    ];
    for (const path of paths) {
      for (const q of ['page=0', 'page=-1', 'page=1.5', 'page=abc',
        'pageSize=0', 'pageSize=101', 'pageSize=2.5', 'pageSize=']) {
        const res = await get(`${path}?${q}`).expect(400);
        expect(res.body.code).toBe('INVALID_PAGINATION');
      }
      await http().get(path).expect(401);
      await http().get(path).set(as('customer')).expect(403);
    }
    // موظف دعم نشط بلا sellers:read ولا delivery:read.
    await prisma.user.create({
      data: {
        id: 'user-b77-support', phone: '+967770000771',
        nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
        adminStatus: 'active', isDemo: true,
      },
    });
    tokens.support = await login('770000771');
    for (const path of paths) {
      await http().get(path).set(as('support')).expect(403);
    }
  });
});
