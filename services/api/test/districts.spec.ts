import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('Yemen Market API — districts (sample)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['sanaa-city', 10],
    ['aden', 8],
    ['taiz', 8],
  ])(
    'GET /regions/governorates/%s/districts returns %i sample districts',
    async (code, count) => {
      const res = await request(app.getHttpServer())
        .get(`/regions/governorates/${code}/districts`)
        .expect(200);
      expect(res.body.meta).toMatchObject({
        count,
        governorateCode: code,
        isSample: true,
      });
      expect(res.body.data).toHaveLength(count);
      const codes = res.body.data.map((d: { code: string }) => d.code);
      expect(new Set(codes).size).toBe(count);
      for (const d of res.body.data) {
        expect(d.governorateCode).toBe(code);
        expect(d.nameAr).toBeTruthy();
        expect(d.nameEn).toBeTruthy();
        expect(d.isSample).toBe(true);
      }
    },
  );

  it('GET single district returns it', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/aden/districts/al-mansoura')
      .expect(200);
    expect(res.body.data).toEqual({
      code: 'al-mansoura',
      governorateCode: 'aden',
      nameAr: 'المنصورة',
      nameEn: 'Al Mansoura',
      isSample: true,
    });
  });

  it('search by Arabic name within a governorate', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/districts')
      .query({ governorate: 'aden', q: 'المنصورة' })
      .expect(200);
    expect(res.body.meta).toMatchObject({
      count: 1,
      governorateCode: 'aden',
      isSample: true,
    });
    expect(res.body.data[0].code).toBe('al-mansoura');
  });

  it('search by English name (case-insensitive) and by code', async () => {
    const byName = await request(app.getHttpServer())
      .get('/regions/districts')
      .query({ q: 'mansoura' })
      .expect(200);
    expect(byName.body.data.map((d: { code: string }) => d.code)).toContain(
      'al-mansoura',
    );

    const byCode = await request(app.getHttpServer())
      .get('/regions/districts')
      .query({ governorate: 'taiz', q: 'al-qahirah' })
      .expect(200);
    expect(byCode.body.meta.count).toBe(1);
    expect(byCode.body.data[0].nameAr).toBe('القاهرة');
  });

  it('search without filters returns the whole sample (26)', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/districts')
      .expect(200);
    expect(res.body.meta.count).toBe(26);
    expect(res.body.data).toHaveLength(26);
  });

  it('governorate without sample districts returns empty list with note, not an error', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/ibb/districts')
      .expect(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta).toMatchObject({
      count: 0,
      governorateCode: 'ibb',
      isSample: true,
    });
    expect(res.body.meta.noteAr).toBeTruthy();
    expect(res.body.meta.noteEn).toBeTruthy();
  });

  it('invalid governorate code format returns bilingual 400', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/ADEN/districts')
      .expect(400);
    expect(res.body.code).toBe('INVALID_GOVERNORATE_CODE');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();

    const search = await request(app.getHttpServer())
      .get('/regions/districts')
      .query({ governorate: 'ADEN' })
      .expect(400);
    expect(search.body.code).toBe('INVALID_GOVERNORATE_CODE');
  });

  it('unknown governorate returns bilingual 404', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/atlantis/districts')
      .expect(404);
    expect(res.body.code).toBe('GOVERNORATE_NOT_FOUND');
    expect(res.body.messageAr).toBe('المحافظة غير موجودة');
    expect(res.body.messageEn).toBe('Governorate not found');
  });

  it('unknown district returns bilingual 404', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/aden/districts/atlantis')
      .expect(404);
    expect(res.body.code).toBe('DISTRICT_NOT_FOUND');
    expect(res.body.messageAr).toBe('المديرية غير موجودة');
    expect(res.body.messageEn).toBe('District not found');
  });

  it('district from another governorate is not found under this one', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/taiz/districts/al-mansoura')
      .expect(404);
    expect(res.body.code).toBe('DISTRICT_NOT_FOUND');
  });

  it('invalid district code format returns bilingual 400', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/aden/districts/AL-MANSOURA')
      .expect(400);
    expect(res.body.code).toBe('INVALID_DISTRICT_CODE');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });
});
