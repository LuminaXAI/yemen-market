import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { resetTestDatabase } from './reset-test-db';
/** الدفعة 128: نسخ قائمة محفوظة إلى المقارنة — اختصار متغيرات وموجود بلقطته وغير متاح وحد 4 وعزل 404 وأدوار وجسم صارم وعدم تكرار وتزامن وحقن فشل rollback — PostgreSQL معزول. */
const PHONES = { customer: '770000001', customer2: '770000002', seller: '770000003', admin: '770000004', driver: '770000005' };
describe('Saved list copy to compare (batch 128)', () => {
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
    seq++; const sku=`B128-${seq}-${randomUUID().slice(0,6).toUpperCase()}`;
    const res=await http().post('/seller/products').set(as('seller')).send({sku,categoryId:'cat-food',nameAr:`منتج ${seq}`,nameEn:`Product ${seq}`,descriptionAr:'وصف تجريبي موسوم',priceYer,status,lowStockThreshold:1,variants:variants??[{sku:`${sku}-V1`,nameAr:'عبوة',nameEn:'Pack',priceDeltaYer:0,stock:5,attributes:{}}],tags:[],images:[]}).expect(201);
    return res.body.data;
  }
  const userOf=(role:string)=>prisma.user.findFirstOrThrow({where:{phone:{endsWith:PHONES[role as keyof typeof PHONES]}}});
  const compareRows=async(role='customer')=>{const u=await userOf(role);return prisma.customerComparisonItem.findMany({where:{customerId:u.id},orderBy:{seq:'asc'}});};

  const createList=(name:string,role='customer')=>http().post('/customer/saved-lists').set(as(role)).send({name});
  async function addLine(listId:string,product:any,variant:any,role='customer'){
    const u=await userOf(role);
    await prisma.customerSavedListItem.create({data:{listId,customerId:u.id,productId:product.id,variantId:variant.id,sellerId:product.sellerId,quantity:2,unitPriceAtAddYer:product.priceYer+variant.priceDeltaYer,productNameAr:product.nameAr,variantNameAr:variant.nameAr}});
  }
  const copy=(id:string,body:object={},role='customer')=>http().post(`/customer/saved-lists/${id}/copy-to-compare`).set(as(role)).send(body);
  const audits=()=>prisma.customerSavedListOperation.count({where:{action:'saved_list_copied_to_compare'}});
  it('copies per product, duplicate variants collapse, resend safe',async()=>{
    const p1=await createProduct(10000,[{sku:`B128A-${seq}`,nameAr:'كبيرة',nameEn:'Large',priceDeltaYer:2000,stock:5,attributes:{}},{sku:`B128B-${seq}`,nameAr:'صغيرة',nameEn:'Small',priceDeltaYer:-3000,stock:0,attributes:{}}]);
    const p2=await createProduct(5000); const p3=await createProduct(7000);
    const u=await userOf('customer');
    await prisma.customerComparisonItem.create({data:{customerId:u.id,productId:p3.id,nameSnapshotAr:'لقطة قديمة'}});
    const list=(await createList('إلى المقارنة').expect(201)).body.data;
    await addLine(list.id,p1,p1.variants[0]); await addLine(list.id,p1,p1.variants[1]);
    await addLine(list.id,p2,p2.variants[0]); await addLine(list.id,p3,p3.variants[0]);
    const res=await copy(list.id,{idempotencyKey:'b128-copy-key-1'}).expect(200);
    expect(res.body.data).toMatchObject({sourceListId:list.id,lineCount:4,addedCount:2,alreadyInCompareCount:1,skippedCount:1,compareCountAfter:3,alreadyApplied:false});
    expect(res.body.data.items.map((i:any)=>i.outcome)).toEqual(['added','duplicate_in_list','added','already_in_compare']);
    expect(res.body.data.list.items).toHaveLength(4);
    expect((await compareRows()).find(r=>r.productId===p3.id)).toMatchObject({nameSnapshotAr:'لقطة قديمة'});
    expect(await audits()).toBe(1);
    const again=await copy(list.id,{idempotencyKey:'b128-copy-key-1'}).expect(200);
    expect(again.body.data.alreadyApplied).toBe(true); expect(await compareRows()).toHaveLength(3); expect(await audits()).toBe(1);
    const other=(await createList('أخرى').expect(201)).body.data;
    await copy(other.id,{idempotencyKey:'b128-copy-key-1'}).expect(409);
    const second=await copy(list.id).expect(200);
    expect(second.body.data).toMatchObject({addedCount:0,alreadyInCompareCount:3});
  });
  it('unavailable skipped without price leak, limit 4 enforced',async()=>{
    const p1=await createProduct(9000); const p2=await createProduct(8000);
    const list=(await createList('حدود').expect(201)).body.data;
    await addLine(list.id,p1,p1.variants[0]); await addLine(list.id,p2,p2.variants[0]);
    await prisma.product.update({where:{id:p1.id},data:{status:'draft',priceYer:424242}});
    const res=await copy(list.id).expect(200);
    expect(res.body.data.items.map((i:any)=>i.outcome)).toEqual(['skipped_unavailable','added']);
    expect(JSON.stringify(res.body.data.items)).not.toContain('424242');
    const p3=await createProduct(); const p4=await createProduct();
    await http().post('/customer/compare').set(as('customer')).send({productId:p3.id}).expect(201);
    await http().post('/customer/compare').set(as('customer')).send({productId:p4.id}).expect(201);
    const p5=await createProduct(); const p6=await createProduct();
    await addLine(list.id,p5,p5.variants[0]); await addLine(list.id,p6,p6.variants[0]);
    const limited=await copy(list.id).expect(200);
    expect(limited.body.data.items.map((i:any)=>i.outcome)).toEqual(['skipped_unavailable','already_in_compare','added','skipped_compare_limit']);
    expect(limited.body.data.compareCountAfter).toBe(4); expect(await compareRows()).toHaveLength(4);
  });
  it('isolation, roles, strict body and empty list',async()=>{
    const list=(await createList('خاصة').expect(201)).body.data;
    await copy(list.id,{},'customer2').expect(404);
    for(const role of ['seller','admin','driver']) await copy(list.id,{},role).expect(403);
    await http().post(`/customer/saved-lists/${list.id}/copy-to-compare`).send({}).expect(401);
    await copy(list.id,{hacker:true}).expect(400); await copy(list.id,{idempotencyKey:'x'}).expect(400);
    const empty=await copy(list.id).expect(200);
    expect(empty.body.data).toMatchObject({lineCount:0,addedCount:0});
    expect(await compareRows()).toHaveLength(0);
  });
  it('concurrent copies add once; failure rolls back',async()=>{
    const p1=await createProduct();
    const list=(await createList('تزامن').expect(201)).body.data;
    await addLine(list.id,p1,p1.variants[0]);
    const [a,b]=await Promise.all([copy(list.id,{idempotencyKey:'b128-race-key-1'}),copy(list.id,{idempotencyKey:'b128-race-key-1'})]);
    expect([a.status,b.status]).toEqual([200,200]);
    expect([a.body.data.alreadyApplied,b.body.data.alreadyApplied].sort()).toEqual([false,true]);
    expect(await compareRows()).toHaveLength(1); expect(await audits()).toBe(1);
    const p2=await createProduct(); await addLine(list.id,p2,p2.variants[0]);
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION b128_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'b128 injected'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER b128_fail_trigger BEFORE INSERT ON customer_saved_list_operations FOR EACH ROW WHEN (NEW.action='saved_list_copied_to_compare') EXECUTE FUNCTION b128_fail()`);
    await copy(list.id).expect(500); expect(await compareRows()).toHaveLength(1); expect(await audits()).toBe(1);
    await prisma.$executeRawUnsafe('DROP TRIGGER b128_fail_trigger ON customer_saved_list_operations');
    await prisma.$executeRawUnsafe('DROP FUNCTION b128_fail()');
    const res=await copy(list.id).expect(200); expect(res.body.data.addedCount).toBe(1);
    expect(await compareRows()).toHaveLength(2); expect(await audits()).toBe(2);
  });
});
