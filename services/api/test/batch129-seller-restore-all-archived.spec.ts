import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';
/** الدفعة 129: استعادة البائع كل منتجاته المؤرشفة — مؤرشف وحده مسودة وإيقاف إدارة باقٍ وعزل وأدوار وجسم صارم وعدم تكرار وتزامن وحقن فشل rollback — PostgreSQL معزول. */
const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005' };
describe('Seller restore all archived (batch 129)', () => {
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
    seq++; const sku=`B129-${seq}-${randomUUID().slice(0,6).toUpperCase()}`;
    const res=await http().post('/seller/products').set(as('seller')).send({sku,categoryId:'cat-food',nameAr:`منتج ${seq}`,nameEn:`Product ${seq}`,descriptionAr:'وصف تجريبي موسوم',priceYer,status,lowStockThreshold:1,variants:variants??[{sku:`${sku}-V1`,nameAr:'عبوة',nameEn:'Pack',priceDeltaYer:0,stock:5,attributes:{}}],tags:[],images:[]}).expect(201);
    return res.body.data;
  }
  const userOf=(role:string)=>prisma.user.findFirstOrThrow({where:{phone:{endsWith:PHONES[role as keyof typeof PHONES]}}});
  const compareRows=async(role='customer')=>{const u=await userOf(role);return prisma.customerComparisonItem.findMany({where:{customerId:u.id},orderBy:{seq:'asc'}});};

  const restoreAll=(body:object={reason:'استعادة كتالوج تجريبي'},role='seller')=>http().post('/seller/products/restore-all').set(as(role)).send(body);
  const audits=async()=>{const s=await userOf('seller');return prisma.productAuditLog.count({where:{sellerId:s.sellerId!,action:'restored',reasonAr:'استعادة كتالوج تجريبي'}});};
  const productOf=(id:string)=>prisma.product.findUniqueOrThrow({where:{id}});
  const archive=async(id:string,extra:object={})=>prisma.product.update({where:{id},data:{archivedAt:new Date(),...extra}});
  it('restores archived only as drafts, admin suspension stays, resend safe',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const a1=await createProduct(); await archive(a1.id,{status:'draft'});
    const a2=await createProduct(); await archive(a2.id,{status:'suspended',suspendedBy:'admin'});
    const pub=await createProduct(); const draft=await createProduct(10000,undefined,'draft');
    const stockBefore=(await prisma.productVariant.findFirstOrThrow({where:{productId:a1.id}})).stock;
    const res=await restoreAll().expect(200);
    expect(res.body.data).toMatchObject({totalCount:4,restoredCount:2,alreadyNotArchivedCount:2,skippedCount:0,archivedCountAfter:0,alreadyApplied:false});
    const outcomeOf=(id:string)=>res.body.data.items.find((i:any)=>i.productId===id).outcome;
    expect(outcomeOf(a1.id)).toBe('restored'); expect(outcomeOf(a2.id)).toBe('restored');
    expect(outcomeOf(pub.id)).toBe('already_not_archived'); expect(outcomeOf(draft.id)).toBe('already_not_archived');
    expect(await productOf(a1.id)).toMatchObject({status:'draft',archivedAt:null});
    expect(await productOf(a2.id)).toMatchObject({status:'suspended',suspendedBy:'admin',archivedAt:null});
    expect((await productOf(pub.id)).status).toBe('published');
    expect((await prisma.productVariant.findFirstOrThrow({where:{productId:a1.id}})).stock).toBe(stockBefore);
    expect(await audits()).toBe(2);
    const again=await restoreAll().expect(200);
    expect(again.body.data).toMatchObject({restoredCount:0,alreadyApplied:true});
    expect(await audits()).toBe(2);
  });
  it('isolation, roles, strict body and reason required',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const a1=await createProduct(); await archive(a1.id,{status:'draft'});
    for(const role of ['customer','admin','driver']) await restoreAll({reason:'سبب صالح'},role).expect(403);
    await http().post('/seller/products/restore-all').send({reason:'سبب صالح'}).expect(401);
    await restoreAll({}).expect(400); await restoreAll({reason:'ab'}).expect(400);
    await restoreAll({reason:'سبب صالح',hacker:true}).expect(400);
    expect((await productOf(a1.id)).archivedAt).not.toBeNull(); expect(await audits()).toBe(0);
  });
  it('concurrent restore-all applies once; failure rolls back',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const a1=await createProduct(); await archive(a1.id,{status:'draft'});
    const a2=await createProduct(); await archive(a2.id,{status:'draft'});
    const [a,b]=await Promise.all([restoreAll(),restoreAll()]);
    expect([a.status,b.status]).toEqual([200,200]);
    expect([a.body.data.restoredCount,b.body.data.restoredCount].sort()).toEqual([0,2]);
    expect(await audits()).toBe(2);
    const a3=await createProduct(); await archive(a3.id,{status:'draft'});
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION b129_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'b129 injected'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER b129_fail_trigger BEFORE INSERT ON product_audit_log FOR EACH ROW WHEN (NEW.action='restored') EXECUTE FUNCTION b129_fail()`);
    await restoreAll().expect(500);
    expect((await productOf(a3.id)).archivedAt).not.toBeNull(); expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe('DROP TRIGGER b129_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b129_fail()');
    const res=await restoreAll().expect(200); expect(res.body.data.restoredCount).toBe(1);
    expect((await productOf(a3.id)).archivedAt).toBeNull(); expect(await audits()).toBe(3);
  });
});
