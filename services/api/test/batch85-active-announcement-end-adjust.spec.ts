import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';

/**
 * الدفعة 85: تمديد/تقصير نهاية إعلان متجر نشط — بعدم
 * تكرار وإصدار تفاؤلي وتدقيق بالنهاية السابقة وإشعار
 * بائع وإدارة sellers:read وبلا إعادة إشعار للمتابعين،
 * وحدود وعزل وسباق وحقن فشل rollback — على PostgreSQL
 * حقيقي معزول.
 */
const PHONES = {
  customer: '770000001', seller: '770000003',
  admin: '770000004', seller2: '770000006',
};
const HOUR = 3600_000;
describe('Active announcement end adjust (batch 85)', () => {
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
    await prisma.user.createMany({
      data: [
        {
          id: 'user-b85-reviewer', phone: '+967770000851',
          nameAr: 'مراجع اختبار', role: 'admin', adminRole: 'reviewer',
          adminStatus: 'active', isDemo: true,
        },
        {
          id: 'user-b85-support', phone: '+967770000852',
          nameAr: 'دعم اختبار', role: 'admin', adminRole: 'support',
          adminStatus: 'active', isDemo: true,
        },
      ],
    });
  });
  afterEach(async () => { await prisma.$disconnect(); await app.close(); });

  const SELLER_ID = 'seller-alnoor-demo';
  const publishActive = async (durationDays = 3) => {
    const res = await http().post('/seller/announcements')
      .set(as('seller')).send({
        titleAr: 'عرض نشط', titleEn: 'Active offer',
        bodyAr: 'عرضنا جارٍ في المتجر', bodyEn: 'Offer running',
        durationDays,
      }).expect(201);
    return res.body.data.announcement;
  };
  const adjust = (role: string, id: string, body: object) =>
    http().patch(`/seller/announcements/${id}/active-end`)
      .set(as(role)).send(body);
  const audits = (id: string) => prisma.sellerAnnouncementAuditLog.count({
    where: {
      announcementId: id,
      action: 'seller_announcement_active_end_adjusted',
    },
  });
  const notices = (id: string) => prisma.outboxEvent.findMany({
    where: {
      aggregateId: id,
      eventType: 'seller_announcement_active_end_adjusted',
    },
  });
  const followerNotices = (id: string) => prisma.outboxEvent.count({
    where: { aggregateId: id, eventType: 'store_announcement' },
  });
  const runDue = () => http()
    .post('/admin/scheduler/jobs/seller_announcements_due/run')
    .set(as('admin'))
    .send({ reason: 'فحص انتهاء إعلان للاختبار' }).expect(200);

  it('owner extends then shortens, resend idempotent, no follower re-notice', async () => {
    await http().post('/customer/store-follows').set(as('customer'))
      .send({ sellerId: SELLER_ID }).expect(201);
    const ann = await publishActive(3);
    expect(await followerNotices(ann.id)).toBe(1);
    const extended = new Date(
      Date.parse(ann.startsAt) + 10 * 24 * HOUR).toISOString();
    const res = await adjust('seller', ann.id, {
      endsAt: extended, expectedVersion: ann.version,
    }).expect(200);
    expect(res.body.data.alreadyApplied).toBe(false);
    expect(res.body.data.announcement.endsAt).toBe(extended);
    expect(res.body.data.announcement.status).toBe('active');
    expect(await audits(ann.id)).toBe(1);
    const audit = await prisma.sellerAnnouncementAuditLog.findFirstOrThrow({
      where: { action: 'seller_announcement_active_end_adjusted' },
    });
    expect(audit.previousEndsAt?.toISOString()).toBe(ann.endsAt);
    const sent = await notices(ann.id);
    // البائع + مالك + مراجع sellers:read، لا دعم بلا الصلاحية.
    expect(sent.map((r) => r.recipientUserId).sort()).toEqual([
      'user-b85-reviewer', 'user-demo-admin', 'user-demo-seller',
    ]);
    expect(JSON.stringify(sent)).not.toContain('770000003');
    // لا إعادة إشعار للمتابعين عند التعديل.
    expect(await followerNotices(ann.id)).toBe(1);

    // إعادة إرسال مطابقة بالإصدار القديم: لا أثر ثانٍ.
    const again = await adjust('seller', ann.id, {
      endsAt: extended, expectedVersion: ann.version,
    }).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true);
    expect(await audits(ann.id)).toBe(1);
    expect(await notices(ann.id)).toHaveLength(3);

    // تقصير لاحق بإصدار حالي.
    const shortened = new Date(
      Date.parse(ann.startsAt) + 2 * 24 * HOUR).toISOString();
    const v = res.body.data.announcement.version;
    const cut = await adjust('seller', ann.id, {
      endsAt: shortened, expectedVersion: v,
    }).expect(200);
    expect(cut.body.data.announcement.endsAt).toBe(shortened);
    expect(await audits(ann.id)).toBe(2);
    expect(await followerNotices(ann.id)).toBe(1);
  });

  it('isolation, roles, strict body and bounds', async () => {
    const ann = await publishActive(3);
    const target = new Date(Date.now() + 5 * 24 * HOUR).toISOString();
    await adjust('seller2', ann.id, {
      endsAt: target, expectedVersion: ann.version,
    }).expect(404);
    await adjust('customer', ann.id, {
      endsAt: target, expectedVersion: ann.version,
    }).expect(403);
    await adjust('admin', ann.id, {
      endsAt: target, expectedVersion: ann.version,
    }).expect(403);
    await http().patch(`/seller/announcements/${ann.id}/active-end`)
      .send({ endsAt: target, expectedVersion: ann.version })
      .expect(401);
    await adjust('seller', ann.id, {
      endsAt: target, expectedVersion: ann.version, hacker: true,
    }).expect(400);
    await adjust('seller', ann.id, {
      expectedVersion: ann.version,
    }).expect(400);
    // إصدار خاطئ أو غائب لتغيير فعلي: 409.
    await adjust('seller', ann.id, {
      endsAt: target, expectedVersion: ann.version + 9,
    }).expect(409);
    await adjust('seller', ann.id, { endsAt: target }).expect(409);
    // نهاية ماضية: 400 (للإنهاء الفوري الإنهاء المبكر).
    await adjust('seller', ann.id, {
      endsAt: new Date(Date.now() - HOUR).toISOString(),
      expectedVersion: ann.version,
    }).expect(400);
    // مدة كلية فوق 14 يوماً من البداية: 400.
    await adjust('seller', ann.id, {
      endsAt: new Date(
        Date.parse(ann.startsAt) + 15 * 24 * HOUR).toISOString(),
      expectedVersion: ann.version,
    }).expect(400);
    expect(await audits(ann.id)).toBe(0);
  });

  it('scheduled/ended/expired reject; adjusted end governs expiry notice', async () => {
    // مجدول لم يبدأ: لا تعديل بهذا المسار.
    const scheduled = (await http().post('/seller/announcements')
      .set(as('seller')).send({
        titleAr: 'عرض مجدول', bodyAr: 'يبدأ قريباً في المتجر',
        durationDays: 3,
        startsAt: new Date(Date.now() + HOUR).toISOString(),
      }).expect(201)).body.data.announcement;
    await adjust('seller', scheduled.id, {
      endsAt: new Date(Date.now() + 4 * 24 * HOUR).toISOString(),
      expectedVersion: scheduled.version,
    }).expect(409);
    await http().post(`/seller/announcements/${scheduled.id}/cancel`)
      .set(as('seller'))
      .send({ expectedVersion: scheduled.version }).expect(200);

    const ann = await publishActive(3);
    // تقصير النهاية: إشعار الانتهاء لا يصل قبل النهاية المعدّلة.
    const soon = new Date(Date.now() + 2 * HOUR).toISOString();
    await adjust('seller', ann.id, {
      endsAt: soon, expectedVersion: ann.version,
    }).expect(200);
    await runDue();
    expect(await prisma.outboxEvent.count({
      where: {
        aggregateId: ann.id,
        eventType: 'seller_announcement_expired',
      },
    })).toBe(0);
    // تجاوز النهاية المعدّلة (محاكاة زمن): إشعار انتهاء واحد.
    await prisma.sellerAnnouncement.update({
      where: { id: ann.id },
      data: {
        startsAt: new Date(Date.now() - 3 * HOUR),
        endsAt: new Date(Date.now() - 60_000),
      },
    });
    // منتهٍ قبل مطالبة إشعاره: لا إبعاث بالتعديل.
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.id },
    });
    await adjust('seller', ann.id, {
      endsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
      expectedVersion: row.version,
    }).expect(409);
    await runDue();
    await runDue();
    expect(await prisma.outboxEvent.count({
      where: {
        aggregateId: ann.id,
        eventType: 'seller_announcement_expired',
      },
    })).toBe(1);

    // منهى مبكراً: لا تعديل.
    const ann2 = await publishActive(2);
    await http().post(`/seller/announcements/${ann2.id}/end`)
      .set(as('seller'))
      .send({ expectedVersion: ann2.version }).expect(200);
    const row2 = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann2.id },
    });
    await adjust('seller', ann2.id, {
      endsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
      expectedVersion: row2.version,
    }).expect(409);
  });

  it('concurrent adjusts one winner; adjust vs end one outcome', async () => {
    const ann = await publishActive(3);
    const a = new Date(Date.now() + 6 * 24 * HOUR).toISOString();
    const b = new Date(Date.now() + 7 * 24 * HOUR).toISOString();
    const [r1, r2] = await Promise.all([
      adjust('seller', ann.id, {
        endsAt: a, expectedVersion: ann.version,
      }),
      adjust('seller', ann.id, {
        endsAt: b, expectedVersion: ann.version,
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await audits(ann.id)).toBe(1);
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.id },
    });
    expect([a, b]).toContain(row.endsAt.toISOString());

    // سباق تعديل/إنهاء مبكر: نتيجة واحدة متسقة.
    const ann2 = await (async () => {
      await http().post(`/seller/announcements/${ann.id}/end`)
        .set(as('seller')).send({ expectedVersion: row.version })
        .expect(200);
      return publishActive(2);
    })();
    const [adj, end] = await Promise.all([
      adjust('seller', ann2.id, {
        endsAt: new Date(Date.now() + 5 * 24 * HOUR).toISOString(),
        expectedVersion: ann2.version,
      }),
      http().post(`/seller/announcements/${ann2.id}/end`)
        .set(as('seller')).send({}),
    ]);
    const final = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann2.id },
    });
    if (final.status === 'ended') {
      expect(end.status).toBe(200);
      expect([200, 409]).toContain(adj.status);
    } else {
      expect(adj.status).toBe(200);
      expect(final.status).toBe('published');
    }
    expect(await audits(ann2.id)).toBeLessThanOrEqual(1);
  });

  it('mid-transaction failure rolls back adjustment, audit and notices', async () => {
    const ann = await publishActive(3);
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION b85_fail() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'b85 injected failure'; END;
      $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER b85_fail_trigger
      BEFORE INSERT ON seller_announcement_audit_log
      FOR EACH ROW
      WHEN (NEW.action = 'seller_announcement_active_end_adjusted')
      EXECUTE FUNCTION b85_fail()`);
    const target = new Date(Date.now() + 6 * 24 * HOUR).toISOString();
    await adjust('seller', ann.id, {
      endsAt: target, expectedVersion: ann.version,
    }).expect(500);
    const row = await prisma.sellerAnnouncement.findUniqueOrThrow({
      where: { id: ann.id },
    });
    expect(row.endsAt.toISOString()).toBe(ann.endsAt);
    expect(row.version).toBe(ann.version);
    expect(await audits(ann.id)).toBe(0);
    expect(await notices(ann.id)).toHaveLength(0);
    await prisma.$executeRawUnsafe(
      'DROP TRIGGER b85_fail_trigger ON seller_announcement_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b85_fail()');
    const ok = await adjust('seller', ann.id, {
      endsAt: target, expectedVersion: ann.version,
    }).expect(200);
    expect(ok.body.data.announcement.endsAt).toBe(target);
    expect(await audits(ann.id)).toBe(1);
  });
});
