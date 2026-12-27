import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('Yemen Market API — health & regions', () => {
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

  it('GET /health returns ok', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.service).toBe('yemen-market-api');
    expect(res.body.data.database).toBe('ok');
  });

  it('GET /regions/governorates returns all 22 governorates', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates')
      .expect(200);
    expect(res.body.meta.count).toBe(22);
    expect(res.body.data).toHaveLength(22);
    const codes = res.body.data.map((g: { code: string }) => g.code);
    expect(new Set(codes).size).toBe(22);
    for (const g of res.body.data) {
      expect(g.nameAr).toBeTruthy();
      expect(g.nameEn).toBeTruthy();
    }
  });

  it('GET /regions/governorates/aden returns Aden in Arabic and English', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/aden')
      .expect(200);
    expect(res.body.data).toEqual({
      code: 'aden',
      nameAr: 'عدن',
      nameEn: 'Aden',
    });
  });

  it('GET /regions/governorates/sanaa-city returns the capital secretariat', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/sanaa-city')
      .expect(200);
    expect(res.body.data.nameAr).toBe('أمانة العاصمة');
  });

  it('unknown code returns bilingual 404', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/atlantis')
      .expect(404);
    expect(res.body.code).toBe('GOVERNORATE_NOT_FOUND');
    expect(res.body.messageAr).toBe('المحافظة غير موجودة');
    expect(res.body.messageEn).toBe('Governorate not found');
  });

  it('invalid code format returns bilingual 400', async () => {
    const res = await request(app.getHttpServer())
      .get('/regions/governorates/ADEN')
      .expect(400);
    expect(res.body.code).toBe('INVALID_GOVERNORATE_CODE');
    expect(res.body.messageAr).toBeTruthy();
    expect(res.body.messageEn).toBeTruthy();
  });
});
