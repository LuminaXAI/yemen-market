import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', seller2: '770000006',
};
describe('Scheduled announcement edit/cancel (batch 78)', () => {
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

  const SELLER_ID = 'seller-alnoor-demo';
  const valid = {
    titleAr: 'عرض مجدول', titleEn: 'Scheduled offer',
    bodyAr: 'يبدأ عرضنا قريباً في المتجر',
    bodyEn: 'Our offer starts soon', durationDays: 3,
  };
  const publish = (body: object) =>
    http().post('/seller/announcements').set(as('seller')).send(body);
  const schedule = async () => {
    const res = await publish({
      ...valid,
      startsAt: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    return res.body.data.announcement;
  };
  const edit = (role: string, id: string, body: object) =>
    http().patch(`/seller/announcements/${id}`).set(as(role)).send(body);
  const cancel = (role: string, id: string, body: object) =>
    http().post(`/seller/announcements/${id}/cancel`)
      .set(as(role)).send(body);
  const runDue = () => http()
    .post('/admin/scheduler/jobs/seller_announcements_due/run')
    .set(as('admin'))
    .send({ reason: 'تفعيل إعلانات مجدولة للاختبار' }).expect(200);
  const outboxCount = (id: string) => prisma.outboxEvent.count({
    where: { aggregateId: id, eventType: 'store_announcement' },
  });
  const auditCount = (id: string, action: string) =>
    prisma.sellerAnnouncementAuditLog.count({
      where: { announcementId: id, action },
    });

  it('owner edits scheduled text/duration/start, resend idempotent', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const ann = await schedule();
    const newStart = new Date(Date.now() + 2 * 3600_000);
    const edited = await edit('seller', ann.id, {
      titleAr: 'عرض مجدول معدّل', bodyAr: 'نص معدّل قبل البدء',
      durationDays: 5, startsAt: newStart.toISOString(),
      expectedVersion: ann.version,
    }).expect(200);
    expect(edited.body.data.alreadyApplied).toBe(false);
    expect(edited.body.data.announcement.titleAr)
      .toBe('عرض مجدول معدّل');
    expect(edited.body.data.announcement.status).toBe('scheduled');
    expect(Date.parse(edited.body.data.announcement.endsAt)
      - Date.parse(edited.body.data.announcement.startsAt))
      .toBe(5 * 86400_000);
    expect(await outboxCount(ann.id)).toBe(0);
    expect(await auditCount(ann.id, 'seller_announcement_edited'))
      .toBe(1);
    // إعادة إرسال مطابقة بالإصدار القديم: بلا تدقيق ثانٍ.
    const again = await edit('seller', ann.id, {
      titleAr: 'عرض مجدول معدّل', bodyAr: 'نص معدّل قبل البدء',
      durationDays: 5, startsAt: newStart.toISOString(),
      expectedVersion: ann.version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await auditCount(ann.id, 'seller_announcement_edited'))
      .toBe(1);
    // إصدار خاطئ لتغيير فعلي: 409. بائع آخر: 404. عميل: 403.
    await edit('seller', ann.id, {
      titleAr: 'عنوان آخر تماماً', expectedVersion: ann.version,
    }).expect(409);
    await edit('seller2', ann.id, {
      titleAr: 'عنوان بائع آخر', expectedVersion: 1,
    }).expect(404);
    await edit('customer', ann.id, {
      titleAr: 'عنوان عميل', expectedVersion: 1,
    }).expect(403);
    await http().patch(`/seller/announcements/${ann.id}`)
      .send({ titleAr: 'بلا دخول', expectedVersion: 1 }).expect(401);
    // حدود النص والمدة والبدء والتواصل.
    const v = edited.body.data.announcement.version;
    await edit('seller', ann.id, {
      durationDays: 15, expectedVersion: v,
    }).expect(400);
    await edit('seller', ann.id, {
      startsAt: new Date(Date.now() - 1000).toISOString(),
      expectedVersion: v,
    }).expect(400);
    await edit('seller', ann.id, {
      bodyAr: 'اتصل 771234567 الآن', expectedVersion: v,
    }).expect(400);
    await edit('seller', ann.id, { expectedVersion: v }).expect(400);
    await edit('seller', ann.id, {
      titleAr: 'عنوان بلا إصدار',
    }).expect(409);
    // عند البدء يصل النص المعدّل مرة واحدة.
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await runDue();
    expect(await outboxCount(ann.id)).toBe(1);
    const row = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: ann.id, eventType: 'store_announcement' },
    });
    expect(JSON.stringify(row.payload)).toContain('عرض مجدول معدّل');
    // بعد التفعيل لا تعديل ولا إلغاء بهذا المسار.
    const current = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.id },
    });
    await edit('seller', ann.id, {
      titleAr: 'تعديل بعد البدء', expectedVersion: current.version,
    }).expect(409);
    await cancel('seller', ann.id, {
      expectedVersion: current.version,
    }).expect(409);
  });

  it('cancel frees the slot, keeps history, replacement schedules', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const ann = await schedule();
    // مكان الإعلان الواحد محجوز قبل الإلغاء.
    await publish({
      ...valid,
      startsAt: new Date(Date.now() + 7200_000).toISOString(),
    }).expect(409);
    await cancel('seller2', ann.id, {
      expectedVersion: ann.version,
    }).expect(404);
    const cancelled = await cancel('seller', ann.id, {
      expectedVersion: ann.version,
    }).expect(200);
    expect(cancelled.body.data.alreadyApplied).toBe(false);
    expect(cancelled.body.data.announcement.status).toBe('cancelled');
    expect(await outboxCount(ann.id)).toBe(0);
    expect(await auditCount(ann.id, 'seller_announcement_cancelled'))
      .toBe(1);
    // إعادة إلغاء: alreadyApplied بلا تدقيق ثانٍ، والتاريخ باقٍ.
    const again = await cancel('seller', ann.id, {
      expectedVersion: ann.version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await auditCount(ann.id, 'seller_announcement_cancelled'))
      .toBe(1);
    const mine = await http().get('/seller/announcements')
      .set(as('seller')).expect(200);
    expect(mine.body.data.items[0].status).toBe('cancelled');
    // لا تفعيل ولا إشعار للملغي ولو حان وقته الأصلي.
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    await runDue();
    expect(await outboxCount(ann.id)).toBe(0);
    // بديل يجدول فوراً، وإخفاء إدارة للمجدول يبقى.
    const replacement = await schedule();
    const hidden = await http()
      .post(`/admin/seller-announcements/${replacement.id}/hide`)
      .set(as('admin'))
      .send({
        reason: 'إخفاء إداري تجريبي موثق',
        expectedVersion: replacement.version,
      }).expect(200);
    expect(hidden.body.data.announcement.status).toBe('hidden');
    await edit('seller', replacement.id, {
      titleAr: 'تعديل مخفي', expectedVersion: 1,
    }).expect(409);
    // قائمة إدارة بعدّاد ملغي.
    const adminList = await http()
      .get('/admin/seller-announcements?status=cancelled')
      .set(as('admin')).expect(200);
    expect(adminList.body.data.total).toBe(1);
    expect(adminList.body.data.counts.cancelled).toBe(1);
  });

  it('edit racing activation: one outcome, no duplicate notice', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const ann = await schedule();
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: { startsAt: new Date(Date.now() - 60_000) },
    });
    const [editRes] = await Promise.all([
      edit('seller', ann.id, {
        titleAr: 'سباق تعديل وتفعيل', expectedVersion: ann.version,
      }),
      runDue(),
    ]);
    // البدء حان قبل السباق فالتعديل مرفوض حتماً والتفعيل واحد.
    expect(editRes.status).toBe(409);
    expect(await outboxCount(ann.id)).toBe(1);
    expect(await auditCount(ann.id, 'seller_announcement_activated'))
      .toBe(1);
    await runDue();
    expect(await outboxCount(ann.id)).toBe(1);
  });

  it('mid-transaction failure rolls back edit and audit', async () => {
    const ann = await schedule();
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b78_fail() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'seller_announcement_edited' THEN
          RAISE EXCEPTION 'b78 injected failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b78_fail_trigger BEFORE INSERT
      ON seller_announcement_audit_log
      FOR EACH ROW EXECUTE FUNCTION b78_fail()`);
    try {
      const failed = await edit('seller', ann.id, {
        titleAr: 'تعديل سيفشل منتصف المعاملة',
        expectedVersion: ann.version,
      });
      expect(failed.status).toBeGreaterThanOrEqual(400);
      const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
        where: { id: ann.id },
      });
      expect(row.titleAr).toBe(valid.titleAr);
      expect(row.version).toBe(ann.version);
      expect(await auditCount(ann.id, 'seller_announcement_edited'))
        .toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS b78_fail_trigger '
        + 'ON seller_announcement_audit_log');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS b78_fail()');
    }
    const ok = await edit('seller', ann.id, {
      titleAr: 'تعديل سيفشل منتصف المعاملة',
      expectedVersion: ann.version,
    }).expect(200);
    expect(ok.body.data.alreadyApplied).toBe(false);
  });
});
