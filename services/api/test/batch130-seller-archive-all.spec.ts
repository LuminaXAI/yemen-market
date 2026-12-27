import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';
/** الدفعة 130: أرشفة البائع كل منتجاته غير المؤرشفة — غير المؤرشف وحده يُؤرشف ويُخفى مسودة وإيقاف إدارة باقٍ وعزل وأدوار وجسم صارم وعدم تكرار وتزامن وحقن فشل rollback — PostgreSQL معزول. */
const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005' };
describe('Seller archive all products (batch 130)', () => {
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
    seq++; const sku=`B130-${seq}-${randomUUID().slice(0,6).toUpperCase()}`;
    const res=await http().post('/seller/products').set(as('seller')).send({sku,categoryId:'cat-food',nameAr:`منتج ${seq}`,nameEn:`Product ${seq}`,descriptionAr:'وصف تجريبي موسوم',priceYer,status,lowStockThreshold:1,variants:variants??[{sku:`${sku}-V1`,nameAr:'عبوة',nameEn:'Pack',priceDeltaYer:0,stock:5,attributes:{}}],tags:[],images:[]}).expect(201);
    return res.body.data;
  }
  const userOf=(role:string)=>prisma.user.findFirstOrThrow({where:{phone:{endsWith:PHONES[role as keyof typeof PHONES]}}});
  const compareRows=async(role='customer')=>{const u=await userOf(role);return prisma.customerComparisonItem.findMany({where:{customerId:u.id},orderBy:{seq:'asc'}});};

  const archiveAll=(body:object={reason:'أرشفة كتالوج تجريبي'},role='seller')=>http().post('/seller/products/archive-all').set(as(role)).send(body);
  const audits=async()=>{const s=await userOf('seller');return prisma.productAuditLog.count({where:{sellerId:s.sellerId!,action:'archived',reasonAr:'أرشفة كتالوج تجريبي'}});};
  const productOf=(id:string)=>prisma.product.findUniqueOrThrow({where:{id}});
  const archive=async(id:string,extra:object={})=>prisma.product.update({where:{id},data:{archivedAt:new Date(),...extra}});
  it('archives unarchived only as hidden drafts, admin suspension stays, resend safe',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const pub=await createProduct();
    const susp=await createProduct(); await prisma.product.update({where:{id:susp.id},data:{status:'suspended',suspendedBy:'admin'}});
    const already=await createProduct(); await archive(already.id,{status:'draft'});
    const draft=await createProduct(10000,undefined,'draft');
    const stockBefore=(await prisma.productVariant.findFirstOrThrow({where:{productId:pub.id}})).stock;
    const res=await archiveAll().expect(200);
    expect(res.body.data).toMatchObject({totalCount:4,archivedCount:3,alreadyArchivedCount:1,skippedCount:0,archivedCountAfter:4,publishedCountAfter:0,alreadyApplied:false});
    const outcomeOf=(id:string)=>res.body.data.items.find((i:any)=>i.productId===id).outcome;
    expect(outcomeOf(pub.id)).toBe('archived'); expect(outcomeOf(susp.id)).toBe('archived');
    expect(outcomeOf(draft.id)).toBe('archived'); expect(outcomeOf(already.id)).toBe('already_archived');
    const pubAfter=await productOf(pub.id);
    expect(pubAfter.status).toBe('draft'); expect(pubAfter.archivedAt).not.toBeNull(); expect(pubAfter.archivedByUserId).toBe(seller.id);
    expect(await productOf(susp.id)).toMatchObject({status:'suspended',suspendedBy:'admin'});
    expect((await productOf(susp.id)).archivedAt).not.toBeNull();
    expect((await prisma.productVariant.findFirstOrThrow({where:{productId:pub.id}})).stock).toBe(stockBefore);
    expect(await audits()).toBe(3);
    const again=await archiveAll().expect(200);
    expect(again.body.data).toMatchObject({archivedCount:0,alreadyArchivedCount:4,alreadyApplied:true});
    expect(await audits()).toBe(3);
  });
  it('isolation, roles, strict body and reason required',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const p1=await createProduct();
    const otherBefore=await prisma.product.count({where:{sellerId:{not:seller.sellerId!},archivedAt:{not:null}}});
    for(const role of ['customer','admin','driver']) await archiveAll({reason:'سبب صالح'},role).expect(403);
    await http().post('/seller/products/archive-all').send({reason:'سبب صالح'}).expect(401);
    await archiveAll({}).expect(400); await archiveAll({reason:'ab'}).expect(400);
    await archiveAll({reason:'سبب صالح',hacker:true}).expect(400);
    expect((await productOf(p1.id)).archivedAt).toBeNull(); expect(await audits()).toBe(0);
    await archiveAll().expect(200);
    expect(await prisma.product.count({where:{sellerId:{not:seller.sellerId!},archivedAt:{not:null}}})).toBe(otherBefore);
  });
  it('concurrent archive-all applies once; failure rolls back',async()=>{
    const seller=await userOf('seller');
    await prisma.product.updateMany({where:{sellerId:seller.sellerId!},data:{deletedAt:new Date()}});
    const p1=await createProduct(); const p2=await createProduct();
    const [a,b]=await Promise.all([archiveAll(),archiveAll()]);
    expect([a.status,b.status]).toEqual([200,200]);
    expect([a.body.data.archivedCount,b.body.data.archivedCount].sort()).toEqual([0,2]);
    expect(await audits()).toBe(2);
    const p3=await createProduct();
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION b130_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'b130 injected'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER b130_fail_trigger BEFORE INSERT ON product_audit_log FOR EACH ROW WHEN (NEW.action='archived') EXECUTE FUNCTION b130_fail()`);
    await archiveAll().expect(500);
    expect((await productOf(p3.id)).archivedAt).toBeNull(); expect((await productOf(p3.id)).status).toBe('published'); expect(await audits()).toBe(2);
    await prisma.$executeRawUnsafe('DROP TRIGGER b130_fail_trigger ON product_audit_log');
    await prisma.$executeRawUnsafe('DROP FUNCTION b130_fail()');
    const res=await archiveAll().expect(200); expect(res.body.data.archivedCount).toBe(1);
    expect((await productOf(p3.id)).archivedAt).not.toBeNull(); expect(await audits()).toBe(3);
  });
});
