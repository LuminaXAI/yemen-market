import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';
/** الدفعة 127: نسخ شاهدته مؤخراً إلى المقارنة — أحدث أولاً وموجود بلقطته وغير متاح وحد 4 وعزل وأدوار وجسم صارم وعدم تكرار وتزامن وحقن فشل rollback — PostgreSQL معزول. */
const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005' };
describe('Recently viewed copy to compare (batch 127)', () => {
  let app: INestApplication; let prisma: PrismaClient;
  const tokens: Record<string,string> = {};
  const http = () => request(app.getHttpServer());
  const as = (role:string) => ({ Authorization: `Bearer ${tokens[role]}` });
  async function login(phone:string) {
    const req = await http().post('/auth/otp/request').send({phone}).expect(200);
    const v = await http().post('/auth/otp/verify').send({phone, code:req.body.data.devOtp}).expect(200);
    return v.body.data.tokens.accessToken as string;
  }
  beforeEach(async () => {
    await resetTestDatabase(); process.env.AUTH_DEV_OTP_EXPOSE='true'; process.env.NODE_ENV='test';
    const m = await Test.createTestingModule({imports:[AppModule]}).compile();
    app=m.createNestApplication(); await app.init();
    prisma=new PrismaClient({adapter:new PrismaPg({connectionString:process.env.DIRECT_URL!})});
    for (const [r,p] of Object.entries(PHONES)) tokens[r]=await login(p);
  });
  afterEach(async()=>{await prisma.$disconnect(); await app.close();});
  let seq=0;
  async function createProduct(priceYer=10000, variants?:object[], status='published') {
    seq++; const sku=`B127-${seq}-${randomUUID().slice(0,6).toUpperCase()}`;
    const res=await http().post('/seller/products').set(as('seller')).send({sku,categoryId:'cat-food',nameAr:`منتج ${seq}`,nameEn:`Product ${seq}`,descriptionAr:'وصف تجريبي موسوم',priceYer,status,lowStockThreshold:1,variants:variants??[{sku:`${sku}-V1`,nameAr:'عبوة',nameEn:'Pack',priceDeltaYer:0,stock:5,attributes:{}}],tags:[],images:[]}).expect(201);
    return res.body.data;
  }
  const userOf=(role:string)=>prisma.user.findFirstOrThrow({where:{phone:{endsWith:PHONES[role as keyof typeof PHONES]}}});
  const compareRows=async(role='customer')=>{const u=await userOf(role);return prisma.customerComparisonItem.findMany({where:{customerId:u.id},orderBy:{seq:'asc'}});};

  const addViewed=(id:string,role='customer')=>http().post('/customer/recently-viewed').set(as(role)).send({productId:id});
  const copy=(body:object={},role='customer')=>http().post('/customer/recently-viewed/copy-to-compare').set(as(role)).send(body);
  const audits=()=>prisma.customerSavedListOperation.count({where:{action:'recently_viewed_copied_to_compare'}});
  it('copies newest first, existing snapshot, paused untouched, resend safe',async()=>{
    const p1=await createProduct(); const p2=await createProduct(); const p3=await createProduct();
    await prisma.productVariant.updateMany({where:{productId:p1.id},data:{stock:0}});
    const u=await userOf('customer');
    await prisma.customerComparisonItem.create({data:{customerId:u.id,productId:p2.id,nameSnapshotAr:'لقطة قديمة'}});
    await addViewed(p1.id).expect(200); await addViewed(p2.id).expect(200); await addViewed(p3.id).expect(200);
    await http().patch('/customer/recently-viewed/preference').set(as('customer')).send({isPaused:true}).expect(200);
    const res=await copy({idempotencyKey:'b127-copy-key-1'}).expect(200);
    expect(res.body.data).toMatchObject({recentlyViewedCount:3,addedCount:2,alreadyInCompareCount:1,skippedCount:0,compareCountAfter:3,alreadyApplied:false});
    expect(res.body.data.items.map((i:any)=>i.productId)).toEqual([p3.id,p2.id,p1.id]);
    expect(res.body.data.items.map((i:any)=>i.outcome)).toEqual(['added','already_in_compare','added']);
    expect((await compareRows()).find(r=>r.productId===p2.id)).toMatchObject({nameSnapshotAr:'لقطة قديمة'});
    expect(await prisma.customerRecentlyViewed.count({where:{customerId:u.id}})).toBe(3);
    expect((await prisma.customerRecentlyViewedPreference.findUniqueOrThrow({where:{customerId:u.id}})).isPaused).toBe(true);
    expect(await audits()).toBe(1);
    const again=await copy({idempotencyKey:'b127-copy-key-1'}).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true); expect(await compareRows()).toHaveLength(3); expect(await audits()).toBe(1);
    await http().post('/customer/recently-viewed/copy-to-favorites').set(as('customer')).send({idempotencyKey:'b127-copy-key-1'}).expect(409);
    const second=await copy().expect(200); expect(second.body.data).toMatchObject({addedCount:0,alreadyInCompareCount:3});
  });
  it('unavailable skipped without price leak, limit 4 enforced',async()=>{
    const p1=await createProduct(9000); const p2=await createProduct(8000);
    await addViewed(p1.id).expect(200); await addViewed(p2.id).expect(200);
    await prisma.product.update({where:{id:p1.id},data:{status:'draft',priceYer:424242}});
    const res=await copy().expect(200);
    expect(res.body.data.items.map((i:any)=>i.outcome)).toEqual(['added','skipped_unavailable']);
    expect(JSON.stringify(res.body.data.items)).not.toContain('424242');
    const p3=await createProduct(); const p4=await createProduct();
    await http().post('/customer/compare').set(as('customer')).send({productId:p3.id}).expect(201);
    await http().post('/customer/compare').set(as('customer')).send({productId:p4.id}).expect(201);
    const p5=await createProduct(); const p6=await createProduct();
    await addViewed(p5.id).expect(200); await addViewed(p6.id).expect(200);
    const limited=await copy().expect(200);
    expect(limited.body.data.items.map((i:any)=>i.outcome)).toEqual(['added','skipped_compare_limit','already_in_compare','skipped_unavailable']);
    expect(limited.body.data.compareCountAfter).toBe(4); expect(await compareRows()).toHaveLength(4);
  });
  it('isolation, roles, strict body and empty',async()=>{
    const p1=await createProduct(); await addViewed(p1.id).expect(200);
    const theirs=await copy({},'customer2').expect(200);
    expect(theirs.body.data).toMatchObject({recentlyViewedCount:0,addedCount:0});
    for(const role of ['seller','admin','driver']) await copy({},role).expect(403);
    await http().post('/customer/recently-viewed/copy-to-compare').send({}).expect(401);
    await copy({hacker:true}).expect(400); await copy({idempotencyKey:'x'}).expect(400);
    expect(await compareRows()).toHaveLength(0);
  });
  it('concurrent copies add once; failure rolls back',async()=>{
    const p1=await createProduct(); await addViewed(p1.id).expect(200);
    const [a,b]=await Promise.all([copy({idempotencyKey:'b127-race-key-1'}),copy({idempotencyKey:'b127-race-key-1'})]);
    expect([a.status,b.status]).toEqual([200,200]);
    expect([a.body.data.alreadyApplied,b.body.data.alreadyApplied].sort()).toEqual([false,true]);
    expect(await compareRows()).toHaveLength(1); expect(await audits()).toBe(1);
    const p2=await createProduct(); await addViewed(p2.id).expect(200);
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION b127_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'b127 injected'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER b127_fail_trigger BEFORE INSERT ON customer_saved_list_operations FOR EACH ROW WHEN (NEW.action='recently_viewed_copied_to_compare') EXECUTE FUNCTION b127_fail()`);
    await copy().expect(500); expect(await compareRows()).toHaveLength(1); expect(await audits()).toBe(1);
    await prisma.$executeRawUnsafe('DROP TRIGGER b127_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b127_fail()');
    const res=await copy().expect(200); expect(res.body.data.addedCount).toBe(1);
    expect(await compareRows()).toHaveLength(2); expect(await audits()).toBe(2);
  });
});
