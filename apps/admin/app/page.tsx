'use client';
import { tt, dataText } from '@/lib/i18n';
import{useCallback,useEffect,useMemo,useRef,useState}from'react';
import dynamic from 'next/dynamic';
/* الدفعة 31: أقسام إدارة ثانوية عند الحاجة لا مع النظرة العامة */
import{useLanguage}from'./language-client';
const SectionLoading=()=>{const{t}=useLanguage();return<div className="loading" role="status" aria-live="polite" aria-busy="true"><p>{t('common.loadingSection')}</p></div>};
const AccountSecurity=dynamic(()=>import('./account-security'),{loading:SectionLoading});
import{wipePwaLocalData}from'@/lib/pwa';
const AdminAfterSales=dynamic(()=>import('./after-sales'),{loading:SectionLoading});
const AdminProductQuestions=dynamic(()=>import('./product-questions'),{loading:SectionLoading});
const AdminStoreClosures=dynamic(()=>import('./store-closures'),{loading:SectionLoading});
const AdminDriverAvailability=dynamic(()=>import('./driver-availability'),{loading:SectionLoading});
const AdminSellerAnnouncements=dynamic(()=>import('./seller-announcements'),{loading:SectionLoading});
const AdminOperations=dynamic(()=>import('./operations'),{loading:SectionLoading});
const AdminReports=dynamic(()=>import('./reports'),{loading:SectionLoading});
const AdminInvoices=dynamic(()=>import('./invoices'),{loading:SectionLoading});
const AdminRisk=dynamic(()=>import('./risk'),{loading:SectionLoading});
const AdminTasks=dynamic(()=>import('./tasks'),{loading:SectionLoading});
const AdminScheduler=dynamic(()=>import('./scheduler'),{loading:SectionLoading});
const AdminCatalogTaxonomy=dynamic(()=>import('./catalog-admin'),{loading:SectionLoading});
const AdminContent=dynamic(()=>import('./content-admin'),{loading:SectionLoading});
import{ContentFooterLinks}from'./content';
const AdminDeliveryFees=dynamic(()=>import('./delivery-fees'),{loading:SectionLoading});
const AdminPromotions=dynamic(()=>import('./promotions'),{loading:SectionLoading});
const AdminLoyalty=dynamic(()=>import('./loyalty'),{loading:SectionLoading});
const AdminWallet=dynamic(()=>import('./wallet'),{loading:SectionLoading});
const AdminOnboarding=dynamic(()=>import('./onboarding'),{loading:SectionLoading});
const AdminRegions=dynamic(()=>import('./regions'),{loading:SectionLoading});
const AdminOpsReadiness=dynamic(()=>import('./ops-readiness'),{loading:SectionLoading});
const AdminInventory=dynamic(()=>import('./inventory'),{loading:SectionLoading});
const AdminSupport=dynamic(()=>import('./support'),{loading:SectionLoading});
const AdminStaff=dynamic(()=>import('./staff').then(m=>m.AdminStaff),{loading:SectionLoading});
const AdminAudit=dynamic(()=>import('./staff').then(m=>m.AdminAudit),{loading:SectionLoading});
const NotificationCenter=dynamic(()=>import('./notification-center'),{loading:SectionLoading});
import{ORDER_LABEL,SHIPMENT_LABEL,PRODUCT_LABEL,COD_LABEL,SELLER_APPLICATION_LABEL,SELLER_APPLICATION_ACTION_LABEL,PAYMENT_METHOD_LABEL,PAYMENT_STATUS_LABEL,PAYMENT_AUDIT_LABEL,PAYMENT_ACTION_LABEL,RECEIPT_STATUS_LABEL,RECONCILIATION_LABEL,allowedAdminTransitions,allowedPaymentActions,allowedSellerApplicationActions,apiErrorMessage,buildTransferAccountBody,canAssignDriver,computeMetrics,dateTime,isValidAccountCode,paymentActionNeedsReason,paymentBlocksFulfilment,productImageSrc,receiptSrc,reconciliationAllTrue,sellerApplicationActionNeedsReason,yer,type AdminPayment,type CodRow,type Driver,type ManualTransferReport,type NotificationItem,type Order,type OrderStatus,type PaymentAction,type PaymentStatus,type Product,type SellerApplication,type SellerApplicationAction,type SellerApplicationStatus,type TransferAccount,type TransferAccountForm,PAYABLE_STATUS_LABEL,SETTLEMENT_STATUS_LABEL,SETTLEMENT_ACTION_LABEL,SETTLEMENT_RECONCILIATION_LABEL,allowedSettlementActions,settlementActionNeedsReason,financeReconciliationAllTrue,type SellerPayable,type SellerSettlement,type SettlementAction,type SellerFinanceReport,type CommissionRule,canSeeSection,hasPerm,STAFF_ROLE_LABEL,type StaffRole}from'@/lib/logic';

type Section='opsReadiness'|'operations'|'reports'|'deliveryFees'|'promotions'|'inventory'|'overview'|'orders'|'payments'|'sellerSettlements'|'invoices'|'afterSales'|'productQuestions'|'support'|'shipments'|'cod'|'products'|'sellerApplications'|'storeClosures'|'driverAvailability'|'sellerAnnouncements'|'staff'|'audit'|'notifications'|'accountSecurity'|'regions'|'content'|'risk'|'tasks'|'scheduler'|'catalogTaxonomy'|'loyalty'|'wallet'|'onboarding';
interface User{id:string;phone:string;nameAr?:string; nameEn?: string | null;role:string;adminRole?:StaffRole;adminStatus?:string;permissions?:string[];isDemo:boolean}
interface Gov{code:string;nameAr:string; nameEn?: string | null}
async function api<T>(path:string,init:RequestInit={}):Promise<T>{
 const r=await fetch(`/api/${path}`,{...init,headers:{'content-type':'application/json',...(init.headers??{})}});
 const b=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error(apiErrorMessage(b));
 return b as T;
}
const NAV:{id:Section}[]=[{id:'opsReadiness'},{id:'operations'},{id:'reports'},{id:'risk'},{id:'tasks'},{id:'scheduler'},{id:'catalogTaxonomy'},{id:'content'},{id:'deliveryFees'},{id:'promotions'},{id:'loyalty'},{id:'wallet'},{id:'onboarding'},{id:'inventory'},{id:'overview'},{id:'orders'},{id:'payments'},{id:'sellerSettlements'},{id:'invoices'},{id:'afterSales'},{id:'productQuestions'},{id:'support'},{id:'shipments'},{id:'cod'},{id:'products'},{id:'sellerApplications'},{id:'storeClosures'},{id:'driverAvailability'},{id:'sellerAnnouncements'},{id:'staff'},{id:'audit'},{id:'notifications'},{id:'regions'},{id:'accountSecurity'}];

export default function Page(){
 const{t}=useLanguage(); // الدفعة 43: تنقل رئيسي وعناصر أساسية مترجمة
 const[user,setUser]=useState<User|null>(null);const[boot,setBoot]=useState(true);
 const[section,setSection]=useState<Section>('overview');
 const[orders,setOrders]=useState<Order[]>([]);const[drivers,setDrivers]=useState<Driver[]>([]);
 const[products,setProducts]=useState<Product[]>([]);const[unread,setUnread]=useState(0);
 const[cod,setCod]=useState<{data:CodRow[];totals:{dueYer:number;collectedYer:number;outstandingYer:number;settledYer:number}}|null>(null);
 const[govs,setGovs]=useState<Gov[]>([]);const[loading,setLoading]=useState(false);const[error,setError]=useState('');
 const[toast,setToast]=useState<{text:string;err?:boolean}|null>(null);
 const[selected,setSelected]=useState<Order|null>(null);
 const[q,setQ]=useState('');const[status,setStatus]=useState('');const[gov,setGov]=useState('');const[page,setPage]=useState(1);const[totalPages,setTotalPages]=useState(1);
 const[pq,setPq]=useState('');const[pstatus,setPstatus]=useState('');const[low,setLow]=useState(false);
 const[codDate,setCodDate]=useState('');const[codDriver,setCodDriver]=useState('');
 const say=(text:string,err=false)=>{setToast({text,err});setTimeout(()=>setToast(null),4500)};

 const loadOrders=useCallback(async(p=page)=>{
   const params=new URLSearchParams({page:String(p),pageSize:'20'});
   if(q.trim())params.set('q',q.trim());if(status)params.set('status',status);if(gov)params.set('governorate',gov);
   const r=await api<{data:Order[];meta:{totalPages:number}}>(`admin/orders?${params}`);
   setOrders(r.data);setTotalPages(r.meta.totalPages);
 },[page,q,status,gov]);
 const loadAll=useCallback(async()=>{
   if(!user)return;
   setLoading(true);setError('');
   const perms=user.permissions??[];
   const emptyOrders={data:[] as Order[]};
   try{
     const[all,d,p,n,c,g]=await Promise.all([
       hasPerm(perms,'orders:read')?api<{data:Order[]}>('admin/orders?page=1&pageSize=100'):Promise.resolve(emptyOrders),
       hasPerm(perms,'delivery:read')?api<{data:Driver[]}>('admin/drivers'):Promise.resolve({data:[] as Driver[]}),
       hasPerm(perms,'products:read')?api<{data:Product[]}>('admin/products'):Promise.resolve({data:[] as Product[]}),
       api<{data:{unreadCount:number}}>('notifications/unread-count'),
       (hasPerm(perms,'delivery:read')||hasPerm(perms,'reports:read'))?api<{data:{data:CodRow[];totals:{dueYer:number;collectedYer:number;outstandingYer:number;settledYer:number}}}>('admin/reports/cod'):Promise.resolve({data:null as never}),
       api<{data:Gov[]}>('regions/governorates'),
     ]);
     setOrders(all.data);setDrivers(d.data);setProducts(p.data);setUnread(n.data.unreadCount);setCod(c.data);setGovs(g.data);
   }catch(e){setError(e instanceof Error?e.message:tt('admin.app.could-not-load-dashboard-data'))}
   finally{setLoading(false)}
 },[user]);
 useEffect(()=>{const viewParam42=new URLSearchParams(window.location.search).get('view');if(viewParam42&&NAV.some(n=>n.id===viewParam42))setSection(viewParam42 as Section)},[]); // الدفعة 42: اختصارات PWA
 useEffect(()=>{api<{data:User}>('auth/me').then(r=>{if(r.data.role==='admin')setUser(r.data)}).catch(()=>undefined).finally(()=>setBoot(false))},[]);
 useEffect(()=>{if(user)void loadAll()},[user,loadAll]);
 useEffect(()=>{if(user&&!canSeeSection(user.permissions,section)){const first=NAV.find(n=>canSeeSection(user.permissions,n.id));if(first)setSection(first.id)}},[user,section]);
 const metrics=useMemo(()=>computeMetrics(orders),[orders]);
 const shipments=orders.filter(o=>o.shipment);
 const driverName=(id?:string)=>drivers.find(d=>d.id===id)?.nameAr||tt('admin.app.driver');
 const govName=(code:string)=>dataText(govs.find(g=>g.code===code)?.nameAr, govs.find(g=>g.code===code)?.nameEn) ||code;

 async function act(label:string,fn:()=>Promise<unknown>){
   try{await fn();say(label);setSelected(null);await loadAll()}
   catch(e){say(e instanceof Error?e.message:tt('admin.app.the-action-failed'),true)}
 }
 async function logout(){await api('auth/logout',{method:'POST',body:'{}'}).catch(()=>undefined);await wipePwaLocalData();setUser(null)}
 if(boot)return<main id="main"><div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><div className="skel"/><p>{t('common.checkingSession')}</p></div></main>;
 if(!user)return<Login onLogin={setUser} say={say} toast={toast}/>;

 return<div className="shell">
  <aside className="side">
   <div className="brand"><div className="mark">{tt('admin.app.y')}</div><div><h1>{t('app.store')}</h1><p>{t('common.adminTagline')}</p></div></div>
   <nav className="nav">{NAV.filter(n=>canSeeSection(user.permissions,n.id)).map(n=><button key={n.id} className={section===n.id?'on':''} onClick={()=>setSection(n.id)}>{t(`nav.admin.${n.id}`)}{n.id==='notifications'&&unread>0&&<span className="badge">{unread}</span>}</button>)}</nav>
   <div style={{padding:"0 14px"}}><ContentFooterLinks audience="admin"/></div><div className="sideFoot"><b>{user.nameAr??t('common.adminFallback')}</b><br/>{user.adminRole&&<span className="tag gold">{STAFF_ROLE_LABEL[user.adminRole]}</span>}<br/><span dir="ltr">{user.phone}</span>{user.isDemo&&<><br/>{t('common.demoAccount')}</>}<button className="logout" onClick={logout}>{t('common.logout')}</button></div>
  </aside>
  <main id="main">
   <div className="top"><div><h2>{t(`nav.admin.${section}`)}</h2><p>{t('common.adminSubtitle')}</p></div><span className="pill">{t('common.sanaaFirst')}</span></div>
   {error&&<div className="errorBox">{error}<br/><button className="btn small" onClick={loadAll}>{t('common.retry')}</button></div>}
   {loading&&orders.length===0?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><div className="skel"/><div className="skel"/><p>{t('common.loadingOps')}</p></div>:<>
   {section==='opsReadiness'&&<AdminOpsReadiness say={say} canWrite={hasPerm(user.permissions,'ops:write')}/>}
   {section==='operations'&&<AdminOperations govs={govs} say={say} canDecide={hasPerm(user.permissions,'launch:write')}/>}
   {section==='reports'&&<AdminReports say={say} canExportSellers={hasPerm(user.permissions,'finance:read')} canExportDrivers={hasPerm(user.permissions,'delivery:read')||hasPerm(user.permissions,'finance:read')}/>}
   {section==='risk'&&<AdminRisk say={say} canWrite={hasPerm(user.permissions,'risk:write')} canDecide={hasPerm(user.permissions,'risk:decide')}/>}
   {section==='tasks'&&<AdminTasks say={say} canWrite={hasPerm(user.permissions,'tasks:write')} canAssign={hasPerm(user.permissions,'tasks:assign')} canExport={hasPerm(user.permissions,'tasks:export')} currentUserId={user.id}/>}
   {section==='scheduler'&&<AdminScheduler say={say} permissions={user.permissions}/>}
   {section==='catalogTaxonomy'&&<AdminCatalogTaxonomy say={say} permissions={user.permissions}/>}
   {section==='content'&&<AdminContent say={say} canWrite={hasPerm(user.permissions,'content:write')} canPublish={hasPerm(user.permissions,'content:publish')} isOwner={user.adminRole==='owner'}/>}
   {section==='deliveryFees'&&<AdminDeliveryFees govs={govs} say={say} canWrite={hasPerm(user.permissions,'delivery_fees:write')}/>}
   {section==='promotions'&&<AdminPromotions say={say} canWrite={hasPerm(user.permissions,'promotions:write')}/>}
   {section==='loyalty'&&<AdminLoyalty say={say} permissions={user.permissions} isOwner={user.adminRole==='owner'}/>}
   {section==='wallet'&&<AdminWallet say={say} permissions={user.permissions} isOwner={user.adminRole==='owner'}/>}
   {section==='onboarding'&&<AdminOnboarding say={say} permissions={user.permissions}/>}
   {section==='regions'&&<AdminRegions say={say} canWrite={hasPerm(user.permissions,'regions:write')}/>}
   {section==='inventory'&&<AdminInventory say={say} canWrite={hasPerm(user.permissions,'inventory:write')} canBulk={hasPerm(user.permissions,'products:write')}/>}
   {section==='overview'&&<>
     <div className="grid cards">
       <Metric label={tt('admin.app.all-orders')} value={String(metrics.total)} hint={tt('admin.app.awaiting-confirmation', { v0: String(metrics.pending) })}/>
       <Metric label={tt('admin.app.active-orders')} value={String(metrics.active)} hint={tt('admin.app.delivered', { v0: String(metrics.delivered) })}/>
       <Metric label={tt('admin.app.orders-value')} value={yer(metrics.revenueYer)} hint={tt('admin.app.excluding-cancelled')}/>
       <Metric label={tt('admin.app.cod-outstanding')} value={yer(metrics.codOutstandingYer)} hint={tt('admin.app.collected-of', { v0: String(yer(metrics.codCollectedYer)), v1: String(yer(metrics.codDueYer)) })}/>
     </div>
     <div className="panel"><div className="panelHead"><h3>{tt('admin.app.latest-orders')}</h3><button className="btn ghost small" onClick={()=>setSection('orders')}>{tt('admin.app.all-orders')}</button></div>
       <OrdersTable orders={orders.slice(0,8)} govName={govName} driverName={driverName} onOpen={setSelected}/></div>
     <div className="panel"><div className="panelHead"><h3>{tt('admin.app.drivers')}</h3><span className="muted small">{tt('admin.app.manual-assignment-behind-the-delivery-adapter')}</span></div>
       {drivers.length===0?<Empty text={tt('admin.app.no-drivers-yet')}/>:<div className="grid cards">{drivers.map(d=><div className="card" key={d.id}><b>{d.nameAr||tt('admin.app.driver')}</b><p className="muted" dir="ltr">{d.phone}</p><span className="tag">{d.activeTasks} {tt('admin.app.active-tasks')}</span>{d.isDemo&&<span className="tag gold">{tt('admin.app.demo')}</span>}</div>)}</div>}</div>
   </>}
   {section==='orders'&&<div className="panel">
     <form className="filters" onSubmit={e=>{e.preventDefault();setPage(1);loadOrders(1).catch(err=>say(err.message,true))}}>
       <input placeholder={tt('admin.app.search-by-order-number-or-customer-phone')} value={q} onChange={e=>setQ(e.target.value)}/>
       <select value={status} onChange={e=>setStatus(e.target.value)}><option value="">{tt('admin.app.all-statuses')}</option>{Object.entries(ORDER_LABEL).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
       <select value={gov} onChange={e=>setGov(e.target.value)}><option value="">{tt('admin.app.all-governorates')}</option>{govs.map(g=><option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}</select>
       <button className="btn">{tt('admin.app.search')}</button>
     </form>
     <OrdersTable orders={orders} govName={govName} driverName={driverName} onOpen={setSelected}/>
     <div className="actions" style={{marginTop:14}}><button className="btn ghost small" disabled={page<=1} onClick={()=>{const p=page-1;setPage(p);loadOrders(p)}}>{tt('admin.app.previous')}</button><span className="muted">{tt('admin.app.page')}{page} {tt('admin.app.of')}{totalPages}</span><button className="btn ghost small" disabled={page>=totalPages} onClick={()=>{const p=page+1;setPage(p);loadOrders(p)}}>{tt('admin.app.next')}</button></div>
   </div>}
   {section==='shipments'&&<div className="panel"><div className="panelHead"><h3>{tt('admin.app.shipment-tracking')}</h3><span className="muted small">{tt('admin.app.the-customer-delivery-code-never-appears-in-this')}</span></div>
     {shipments.length===0?<Empty text={tt('admin.app.no-shipments-yet-assign-a-driver-to-a')}/>:<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.order')}</th><th scope="col">{tt('admin.app.driver-2')}</th><th scope="col">{tt('admin.app.shipment-status')}</th><th scope="col">{tt('admin.app.acceptance')}</th><th scope="col">COD</th><th scope="col">{tt('admin.app.action')}</th></tr></thead><tbody>
       {shipments.map(o=><tr key={o.shipment!.id}><td><b>{o.orderNumber}</b><br/><span className="muted small">{o.customerName} — {govName(o.governorateCode)}</span></td><td>{driverName(o.shipment!.driverUserId)}</td><td><span className="tag">{SHIPMENT_LABEL[o.shipment!.status]}</span></td><td>{o.shipment!.assignmentStatus==='accepted'?tt('admin.app.before-the-task'):o.shipment!.assignmentStatus==='rejected'?tt('admin.app.reject-it'):tt('admin.app.awaiting-acceptance')}</td><td>{o.shipment!.codSettlementStatus==='not_applicable'?<span className="tag">{tt('admin.app.paid-by-transfer-no-cod')}</span>:<>{yer(o.shipment!.codCollectedYer)} / {yer(o.shipment!.codDueYer)}<br/><span className="tag warn">{COD_LABEL[o.shipment!.codSettlementStatus]??o.shipment!.codSettlementStatus}</span></>}</td><td><button className="btn small" onClick={()=>setSelected(o)}>{tt('admin.app.details-actions')}</button></td></tr>)}
     </tbody></table></div>}</div>}
   {section==='cod'&&<div className="panel">
     <form className="filters" onSubmit={e=>{e.preventDefault();const p=new URLSearchParams();if(codDate)p.set('date',codDate);if(codDriver)p.set('driverUserId',codDriver);api<{data:typeof cod}>(`admin/reports/cod?${p}`).then(r=>setCod(r.data)).catch(err=>say(err.message,true))}}>
       <input type="date" value={codDate} onChange={e=>setCodDate(e.target.value)}/>
       <select value={codDriver} onChange={e=>setCodDriver(e.target.value)}><option value="">{tt('admin.app.all-drivers')}</option>{drivers.map(d=><option key={d.id} value={d.id}>{d.nameAr}</option>)}</select>
       <span/><button className="btn">{tt('admin.app.report')}</button>
     </form>
     {cod&&<><div className="grid cards">
       <Metric label={tt('admin.app.due')} value={yer(cod.totals.dueYer)} hint={tt('admin.app.order-totals-snapshot')}/>
       <Metric label={tt('admin.app.collected')} value={yer(cod.totals.collectedYer)} hint={tt('admin.app.from-customers')}/>
       <Metric label={tt('admin.app.outstanding')} value={yer(cod.totals.outstandingYer)} hint={tt('admin.app.not-collected-yet')}/>
       <Metric label={tt('admin.app.settled')} value={yer(cod.totals.settledYer)} hint={tt('admin.app.handed-to-admin')}/>
     </div>
     {cod.data.length===0?<Empty text={tt('admin.app.no-collections-in-this-scope')}/>:<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')} style={{marginTop:16}}><table><thead><tr><th scope="col">{tt('admin.app.today-yemen')}</th><th scope="col">{tt('admin.app.driver-2')}</th><th scope="col">{tt('admin.app.shipments')}</th><th scope="col">{tt('admin.app.due-2')}</th><th scope="col">{tt('admin.app.collected-2')}</th><th scope="col">{tt('admin.app.outstanding-2')}</th><th scope="col">{tt('admin.app.settled-2')}</th></tr></thead><tbody>{cod.data.map((r,i)=><tr key={i}><td>{r.date}</td><td>{driverName(r.driverUserId)}</td><td>{r.shipments}</td><td>{yer(r.dueYer)}</td><td>{yer(r.collectedYer)}</td><td>{yer(r.outstandingYer)}</td><td>{yer(r.settledYer)}</td></tr>)}</tbody></table></div>}</>}
     <p className="muted small">{tt('admin.app.driver-cash-settlement-is-done-from-the-details')}</p>
   </div>}
   {section==='products'&&<div className="panel">
     <form className="filters" onSubmit={e=>{e.preventDefault();const p=new URLSearchParams();if(pq)p.set('q',pq);if(pstatus)p.set('status',pstatus);if(low)p.set('lowStockOnly','true');api<{data:Product[]}>(`admin/products?${p}`).then(r=>setProducts(r.data)).catch(err=>say(err.message,true))}}>
       <input placeholder={tt('admin.app.search-by-product-name-or-sku')} value={pq} onChange={e=>setPq(e.target.value)}/>
       <select value={pstatus} onChange={e=>setPstatus(e.target.value)}><option value="">{tt('admin.app.all-statuses')}</option>{Object.entries(PRODUCT_LABEL).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
       <label className="small"><input type="checkbox" style={{width:'auto'}} checked={low} onChange={e=>setLow(e.target.checked)}/> {tt('admin.app.low-stock-only')}</label>
       <button className="btn">{tt('admin.app.search')}</button>
     </form>
     {products.length===0?<Empty text={tt('admin.app.no-matching-products')}/>:<div className="grid prodGrid">{products.map(p=><ProductCard key={p.id} p={p} act={act} canWrite={hasPerm(user.permissions,'products:write')}/>)}</div>}
   </div>}
   {section==='payments'&&<PaymentsSection say={say} permissions={user.permissions}/>}
   {section==='sellerSettlements'&&<SellerSettlementsSection say={say} permissions={user.permissions}/>}
   {section==='invoices'&&<AdminInvoices variant="admin" showToast={say}/>}
   {section==='afterSales'&&<AdminAfterSales say={say} permissions={user.permissions}/>}
   {section==='productQuestions'&&<AdminProductQuestions say={say} permissions={user.permissions}/>}
   {section==='storeClosures'&&<AdminStoreClosures say={say} permissions={user.permissions}/>}
   {section==='driverAvailability'&&<AdminDriverAvailability say={say}/>}
   {section==='sellerAnnouncements'&&<AdminSellerAnnouncements say={say} permissions={user.permissions}/>}
   {section==='support'&&<AdminSupport say={say} canWrite={hasPerm(user.permissions,'support:write')}/>}
   {section==='sellerApplications'&&<SellerApplicationsSection govName={govName} say={say} canWrite={hasPerm(user.permissions,'sellers:write')}/>}
   {section==='staff'&&<AdminStaff say={say}/>}
   {section==='accountSecurity'&&<AccountSecurity showToast={say} onSignedOut={()=>void logout()} permissions={user.permissions??[]}/>}
   {section==='audit'&&<AdminAudit say={say}/>}
   {section==='notifications'&&<NotificationCenter permissions={user.permissions} onUnreadChange={setUnread} onNavigate={(link)=>{if(link.startsWith('/orders'))setSection('orders');else if(link.startsWith('/shipments'))setSection('shipments');else if(link.startsWith('/product-questions'))setSection('productQuestions');else if(link.startsWith('/support'))setSection('support');else if(link.startsWith('/inventory'))setSection('inventory');else if(link.startsWith('/risk'))setSection('risk');else if(link.startsWith('/tasks'))setSection('tasks');else if(link.startsWith('/scheduler'))setSection('scheduler');else if(link.startsWith('/account/security'))setSection('accountSecurity')}}/>}
   </>}
  </main>
  {selected&&<OrderModal order={selected} drivers={drivers} govName={govName} driverName={driverName} close={()=>setSelected(null)} act={act} permissions={user.permissions}/>}
  {toast&&<div className={`toast${toast.err?' err':''}`}>{toast.text}</div>}
 </div>;
}
function Metric({label,value,hint}:{label:string;value:string;hint:string}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  return<div className="card metric"><small>{label}</small><b>{value}</b><span>{hint}</span></div>}
function Empty({text}:{text:string}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
  return<div className="empty">{text}</div>}
function OrdersTable({orders,govName,driverName,onOpen}:{orders:Order[];govName:(c:string)=>string;driverName:(id?:string)=>string;onOpen:(o:Order)=>void}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 if(orders.length===0)return<Empty text={tt('admin.app.no-matching-orders-yet')}/>;
 return<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.order')}</th><th scope="col">{tt('admin.app.customer')}</th><th scope="col">{tt('admin.app.governorate')}</th><th scope="col">{tt('admin.app.status')}</th><th scope="col">{tt('admin.app.total')}</th><th scope="col">{tt('admin.app.shipment')}</th><th scope="col"></th></tr></thead><tbody>
 {orders.map(o=><tr key={o.id}><td><b>{o.orderNumber}</b><br/><span className="muted small">{dateTime(o.createdAt)}</span></td><td>{o.customerName}<br/><span className="muted small" dir="ltr">{o.phone}</span></td><td>{govName(o.governorateCode)}</td><td><span className={`tag${o.status==='cancelled'?' bad':o.status==='pending_confirmation'?' warn':''}`}>{ORDER_LABEL[o.status]}</span><br/><span className="muted small">{PAYMENT_METHOD_LABEL[o.paymentMethod??'cod']}{o.paymentStatus?` — ${PAYMENT_STATUS_LABEL[o.paymentStatus]}`:''}{o.receiptCondition?<><br/>{tt('admin.receiptCondition.title')}: {tt(`admin.receiptCondition.${o.receiptCondition}`)}</>:''}</span></td><td><b>{yer(o.totalYer)}</b>{o.discountYer>0&&<><br/><span className="muted small">{tt('admin.app.discount')}{yer(o.discountYer)}</span></>}</td><td>{o.shipment?<>{SHIPMENT_LABEL[o.shipment.status]}<br/><span className="muted small">{driverName(o.shipment.driverUserId)}</span></>:'—'}</td><td><button className="btn small" onClick={()=>onOpen(o)}>{tt('admin.app.details')}</button></td></tr>)}
 </tbody></table></div>;
}
function ProductCard({p,act,canWrite}:{p:Product;act:(l:string,f:()=>Promise<unknown>)=>Promise<void>;canWrite:boolean}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[reason,setReason]=useState('');const[imageReason,setImageReason]=useState('');
 return<div className="card prod"><span className={`tag${p.status==='suspended'?' bad':p.status==='draft'?' warn':''}`}>{PRODUCT_LABEL[p.status]}</span>{p.isDemo&&<span className="tag gold">{tt('admin.app.demo')}</span>}
 <h4 style={{marginTop:10}}>{dataText(p.nameAr, p.nameEn)}</h4><p className="muted small">{p.sku} — {p.sellerId}</p>
 {(p.images??[]).length>0&&<div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}>{(p.images??[]).map((img,i)=>{const src=productImageSrc(img,'thumb');return <figure key={img.id??i} style={{margin:0,width:92,textAlign:'center'}}>{src?<img src={src} alt={dataText(img.altAr??p.nameAr, img.altEn??p.nameEn)} width={92} height={72} loading="lazy" decoding="async" style={{width:92,height:72,objectFit:'cover',borderRadius:10}}/>:<div style={{height:72,display:'grid',placeItems:'center',borderRadius:10,background:'#f3ead9'}}>{tt('admin.app.labelled')}</div>}{canWrite&&img.mimeType&&img.id&&<button className="btn danger small" style={{marginTop:5}} disabled={!imageReason.trim()} onClick={()=>{if(window.confirm(tt('admin.app.delete-this-image-from-the-product')))void act(tt('admin.app.image-deleted-by-admin'),()=>api(`admin/product-images/${img.id}`,{method:'DELETE',body:JSON.stringify({reasonAr:imageReason.trim()})}))}}>{tt('admin.app.delete-image')}</button>}</figure>})}</div>}
 {canWrite&&(p.images??[]).some(img=>img.mimeType)&&<input placeholder={tt('admin.app.image-deletion-reason-required-and-audited')} value={imageReason} onChange={e=>setImageReason(e.target.value)} style={{marginTop:9}}/>}
 <p className="price">{yer(p.priceYer)}</p>
 <p className="small">{tt('admin.app.total-stock')}<b>{p.stockSummary.totalStock}</b>{p.stockSummary.lowStock&&<span className="tag warn" style={{marginInlineStart:8}}>{tt('admin.app.low-stock')}</span>}</p>
 {p.status==='suspended'&&dataText(p.suspensionReasonAr, p.suspensionReasonEn)&&<p className="small">{tt('admin.app.suspension-reason')}{dataText(p.suspensionReasonAr, p.suspensionReasonEn)}</p>}
 {!canWrite?<p className="muted small">{tt('admin.app.view-only-your-role-cannot-suspend-products')}</p>:p.status!=='suspended'?<><input placeholder={tt('admin.app.admin-suspension-reason-required')} value={reason} onChange={e=>setReason(e.target.value)}/>
 <button className="btn danger small" style={{marginTop:9}} disabled={!reason.trim()} onClick={()=>act(tt('admin.app.product-suspended-by-admin'),()=>api(`admin/products/${p.id}/suspend`,{method:'POST',body:JSON.stringify({reasonAr:reason.trim()})}))}>{tt('admin.app.suspend-product')}</button></>
 :p.suspendedBy==='admin'?<button className="btn gold small" onClick={()=>act(tt('admin.app.admin-suspension-lifted-the-product-is-a-draft'),()=>api(`admin/products/${p.id}/unsuspend`,{method:'POST',body:'{}'}))}>{tt('admin.app.lift-suspension')}</button>
 :<p className="muted small">{tt('admin.app.suspended-by-the-seller')}</p>}
 </div>;
}

/* الدفعة 31: إدارة تركيز النوافذ — تركيز أولي وحبس Tab وEscape وإعادة تركيز */
function useModalA11y(close:()=>void){
 const ref=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const prev=document.activeElement as HTMLElement|null;
  const el=ref.current;
  const focusables=()=>el?Array.from(el.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(n=>n.offsetParent!==null):[];
  (focusables()[0]??el)?.focus();
  const onKey=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){e.preventDefault();close();return}
   if(e.key!=='Tab')return;
   const f=focusables();if(f.length===0)return;
   const first=f[0],last=f[f.length-1];
   if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}
   else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
  };
  document.addEventListener('keydown',onKey,true);
  return()=>{document.removeEventListener('keydown',onKey,true);prev?.focus?.()};
 },[close]);
 return ref;
}
function OrderModal({order:o,drivers,govName,driverName,close,act,permissions}:{order:Order;drivers:Driver[];govName:(c:string)=>string;driverName:(id?:string)=>string;close:()=>void;act:(l:string,f:()=>Promise<unknown>)=>Promise<void>;permissions?:string[]}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[driverId,setDriverId]=useState(drivers[0]?.id??'');const[settle,setSettle]=useState('');const[reason,setReason]=useState('');
 const[collectAmt,setCollectAmt]=useState('');const[outcome,setOutcome]=useState('full');
 const sh=o.shipment;const modalRef=useModalA11y(close);
 return<div className="modalBack" onClick={close}><div className="modal" ref={modalRef} role="dialog" aria-modal="true" aria-label={tt('admin.app.order-details', { v0: String(o.orderNumber) })} tabIndex={-1} onClick={e=>e.stopPropagation()}>
  <div className="modalHead"><div><h3>{o.orderNumber}</h3><p className="muted">{o.customerName} — <span dir="ltr">{o.phone}</span> — {govName(o.governorateCode)}</p></div><button className="close" onClick={close} aria-label={tt('admin.app.close-dialog')}>×</button></div>
  <div className="kv">
   <div><small>{tt('admin.app.order-status')}</small><b>{ORDER_LABEL[o.status]}</b></div>
   <div><small>{o.paymentMethod==='manual_transfer'?tt('admin.app.manual-transfer-total'):tt('admin.app.cash-on-delivery-total')}</small><b>{yer(o.totalYer)}</b></div>
   <div><small>{tt('admin.app.payment-method')}</small><b>{PAYMENT_METHOD_LABEL[o.paymentMethod??'cod']}{o.paymentStatus?` — ${PAYMENT_STATUS_LABEL[o.paymentStatus]}`:''}</b></div>
   <div><small>{tt('admin.app.address')}</small><b>{o.addressSnapshot?`${o.addressSnapshot.street}${o.addressSnapshot.landmark?` — ${o.addressSnapshot.landmark}`:''}`:o.address}</b></div>
   <div><small>{tt('admin.app.subtotal')}</small>{yer(o.subtotalYer)}</div>
   <div><small>{tt('admin.app.coupon-discount')}</small>{yer(o.discountYer)}{o.couponCode?` (${o.couponCode})`:''}</div>
   <div><small>{tt('admin.app.delivery-fee')}</small>{yer(o.deliveryFeeYer)}{o.deliveryFee?.isDemo?tt('admin.app.labelled-demo-rule'):''}</div>
   {o.deliveryFee&&<div><small>{tt('admin.app.fee-rule-snapshot')}</small><span className="small">{dataText(o.deliveryFee.explanationAr, o.deliveryFee.explanationEn) ||o.deliveryFee.scope}{o.deliveryFee.freeThresholdYer!==null?tt('admin.app.free-threshold', { v0: String(yer(o.deliveryFee.freeThresholdYer)) }):tt('admin.app.no-free-threshold')} {tt('admin.app.borne-on-seller-fault-return-by')}{o.deliveryFee.returnPolicy.sellerFaultBearer??'—'}</span></div>}
  </div>
  <h4>{tt('admin.app.items')}</h4>
  <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table style={{minWidth:0}}><thead><tr><th scope="col">{tt('admin.app.product')}</th><th scope="col">{tt('admin.app.quantity')}</th><th scope="col">{tt('admin.app.unit-price')}</th><th scope="col">{tt('admin.app.total-2')}</th></tr></thead><tbody>
   {o.items.map((i,x)=><tr key={x}><td>{dataText(i.productNameAr, i.productNameEn) ||i.productId}{dataText(i.variantNameAr, i.variantNameEn)?` — ${dataText(i.variantNameAr, i.variantNameEn)}`:''}</td><td>{i.quantity}</td><td>{yer(i.unitPriceYer)}</td><td>{yer(i.lineTotalYer)}</td></tr>)}
  </tbody></table></div>
  <h4>{tt('admin.app.order-actions')}</h4>
  <div className="actions">
   {hasPerm(permissions,'orders:write')?allowedAdminTransitions(o.status).map(s=>{const blocked=paymentBlocksFulfilment(o)&&s!=='cancelled';return<button key={s} disabled={blocked} title={blocked?tt('admin.app.no-confirmation-or-preparation-before-admin-approves-the'):undefined} className={`btn small${s==='cancelled'?' danger':' gold'}`} onClick={()=>act(tt('admin.app.order-is-now', { v0: String(ORDER_LABEL[s]) }),()=>api(`orders/${o.id}/status`,{method:'PATCH',body:JSON.stringify({status:s})}))}>{ORDER_LABEL[s]}</button>}):<span className="muted small">{tt('admin.app.view-only-your-role-cannot-change-the-order')}</span>}
   {paymentBlocksFulfilment(o)&&<span className="muted small">{tt('admin.app.unapproved-manual-transfer-order-confirmation-preparation-and-driver')}</span>}
   {allowedAdminTransitions(o.status).length===0&&<span className="muted small">{tt('admin.app.no-direct-transitions-dispatch-and-delivery-go-through')}</span>}
  </div>
  {canAssignDriver(o)&&hasPerm(permissions,'delivery:write')&&<><h4>{tt('admin.app.assign-a-delivery-driver')}</h4><div className="actions">
    <select style={{maxWidth:320}} value={driverId} onChange={e=>setDriverId(e.target.value)}>{drivers.map(d=><option key={d.id} value={d.id}>{d.nameAr} — {d.activeTasks} {tt('admin.app.active-tasks')}</option>)}</select>
    <button className="btn" disabled={!driverId} onClick={()=>act(tt('admin.app.driver-assigned-and-notified-in-system'),()=>api(`admin/orders/${o.id}/assign-driver`,{method:'POST',body:JSON.stringify({driverUserId:driverId})}))}>{tt('admin.app.assign')}</button>
  </div></>}
  {sh&&<><h4>{tt('admin.app.shipment-collection')}</h4>
   <div className="kv">
    <div><small>{tt('admin.app.driver-2')}</small><b>{driverName(sh.driverUserId)}</b></div>
    <div><small>{tt('admin.app.shipment-status')}</small><b>{SHIPMENT_LABEL[sh.status]}</b></div>
    <div><small>{tt('admin.app.cod-status')}</small><b>{COD_LABEL[sh.codSettlementStatus]??sh.codSettlementStatus}</b></div>
    <div><small>{tt('admin.app.due')}</small>{yer(sh.codDueYer)}</div>
    <div><small>{tt('admin.app.collected')}</small>{yer(sh.codCollectedYer)}</div>
    <div><small>{tt('admin.app.outstanding')}</small>{yer(sh.codOutstandingYer)}</div>
   </div>
   <p className="muted small">{tt('admin.app.the-customer-delivery-code-is-secret-and-never')}</p>
   <div className="actions">
     <button hidden={!hasPerm(permissions,'delivery:write')} className="btn ghost small" onClick={()=>act(tt('admin.app.customer-delivery-code-regenerated-without-showing-it-here'),()=>api(`admin/shipments/${sh.id}/regenerate-otp`,{method:'POST',body:'{}'}))}>{tt('admin.app.regenerate-delivery-code')}</button>
   </div>
   {sh.codSettlementStatus==='not_applicable'&&<p className="muted small">{tt('admin.app.order-paid-by-approved-manual-transfer-no-cod')}</p>}
   <div className="grid" style={{gridTemplateColumns:'1fr 1fr',marginTop:14}}>
     {sh.codSettlementStatus!=='not_applicable'&&<div className="card"><b>{tt('admin.app.record-cod-collection-admin')}</b>
       <select value={outcome} onChange={e=>setOutcome(e.target.value)} style={{margin:'10px 0'}}><option value="full">{tt('admin.app.full')}</option><option value="partial">{tt('admin.app.partial')}</option><option value="refused">{tt('admin.app.payment-refused')}</option></select>
       <input inputMode="numeric" placeholder={tt('admin.app.amount-in-riyals')} value={collectAmt} onChange={e=>setCollectAmt(e.target.value)}/>
       <input placeholder={tt('admin.app.shortfall-refusal-reason-if-needed')} value={reason} onChange={e=>setReason(e.target.value)} style={{marginTop:9}}/>
       <button hidden={!hasPerm(permissions,'delivery:write')} className="btn small" style={{marginTop:10}} onClick={()=>act(tt('admin.app.cod-collection-recorded'),()=>api(`admin/shipments/${sh.id}/cod-collection`,{method:'POST',body:JSON.stringify({outcome,amountYer:Number(collectAmt||0),...(reason.trim()?{reason:reason.trim()}:{})})}))}>{tt('admin.app.record-collection')}</button>
     </div>}
     <div className="card"><b>{sh.codSettlementStatus==='not_applicable'?tt('admin.app.confirm-delivery'):tt('admin.app.driver-cash-settlement-confirm-delivery')}</b>
       {sh.codSettlementStatus!=='not_applicable'&&<><input inputMode="numeric" placeholder={tt('admin.app.settlement-amount-empty-all-collected-unsettled')} value={settle} onChange={e=>setSettle(e.target.value)} style={{margin:'10px 0'}}/>
       <button hidden={!hasPerm(permissions,'finance:write')} className="btn gold small" onClick={()=>act(tt('admin.app.driver-cash-settled'),()=>api(`admin/shipments/${sh.id}/settle`,{method:'POST',body:JSON.stringify(settle?{amountYer:Number(settle)}:{})}))}>{tt('admin.app.cash-settlement')}</button></>}
       <input placeholder={tt('admin.app.admin-delivery-confirmation-reason-required')} value={reason} onChange={e=>setReason(e.target.value)} style={{marginTop:12}}/>
       <button hidden={!hasPerm(permissions,'delivery:write')} className="btn ghost small" style={{marginTop:10}} disabled={!reason.trim()} onClick={()=>act(tt('admin.app.delivery-confirmed-by-admin-with-a-documented-reason'),()=>api(`admin/shipments/${sh.id}/confirm-delivery`,{method:'POST',body:JSON.stringify({reason:reason.trim()})}))}>{tt('admin.app.confirm-delivery-exceptionally')}</button>
     </div>
   </div>
  </>}
  <h4>{tt('admin.app.application-history')}</h4>
  <div className="timeline">{o.auditLog.map((a,i)=><div key={i}><b>{ORDER_LABEL[a.toStatus as OrderStatus]??a.toStatus}</b> <span className="muted small">{dateTime(a.at)}{a.actorRole?` — ${a.actorRole}`:''}</span></div>)}</div>
 </div></div>;
}
function Login({onLogin,say,toast}:{onLogin:(u:User)=>void;say:(t:string,e?:boolean)=>void;toast:{text:string;err?:boolean}|null}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[phone,setPhone]=useState('770000004');const[code,setCode]=useState('');const[step,setStep]=useState(1);const[devOtp,setDevOtp]=useState('');const[busy,setBusy]=useState(false);const[reactivate,setReactivate]=useState(false);
 async function request(){setBusy(true);try{const r=await api<{data:{devOtp?:string}}>('auth/otp/request',{method:'POST',body:JSON.stringify({phone})});setDevOtp(r.data.devOtp??'');setStep(2);say(tt('admin.app.demo-verification-code-sent'))}catch(e){say(e instanceof Error?e.message:tt('admin.app.code-request-failed'),true)}finally{setBusy(false)}}
 async function verify(){setBusy(true);try{const r=await api<{data:{user:User}}>('auth/otp/verify',{method:'POST',body:JSON.stringify({phone,code,reactivate})});say(tt('admin.app.welcome-to-the-admin-console'));onLogin(r.data.user)}catch(e){say(e instanceof Error?e.message:tt('admin.app.verification-failed'),true)}finally{setBusy(false)}}
 return<div className="loginWrap"><div className="login">
  <div className="mark">{tt('admin.app.y')}</div><h1>{tt('admin.app.yemen-market-admin-console')}</h1>
  <p>{tt('admin.app.admin-sign-in-by-phone-number-and-verification')}</p>
  <div className="demoNote">{tt('admin.app.labelled-demo-admin-account')}<b dir="ltr">770000004</b> {tt('admin.app.no-real-sms-yet-the-demo-code-appears')}</div>
  <div className="field"><label>{tt('admin.app.yemeni-phone-number')}</label><input dir="ltr" inputMode="tel" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="77xxxxxxx"/></div>
  {step===2&&<><div className="field"><label>{tt('admin.app.verification-code')}</label><input dir="ltr" inputMode="numeric" maxLength={6} value={code} onChange={e=>setCode(e.target.value)} placeholder="••••••"/></div>
  {devOtp&&<div className="demoNote">{tt('admin.app.demo-development-code')}<b dir="ltr">{devOtp}</b></div>}<label className="row"><input type="checkbox" checked={reactivate} onChange={e=>setReactivate(e.target.checked)}/><span>{tt('admin.app.my-account-is-deactivated-or-pending-deletion-and')}</span></label></>}
  {step===1?<button className="btn gold" style={{width:'100%'}} disabled={busy||phone.trim().length<9} onClick={request}>{tt('admin.app.request-verification-code')}</button>
  :<div className="actions"><button className="btn gold" disabled={busy||code.length!==6} onClick={verify}>{tt('admin.app.enter-console')}</button><button className="btn ghost" disabled={busy} onClick={request}>{tt('admin.app.resend-code')}</button></div>}
  {toast&&<div className={`toast${toast.err?' err':''}`}>{toast.text}</div>}
 </div></div>;
}

function SellerApplicationsSection({govName,say,canWrite}:{govName:(c:string)=>string;say:(t:string,e?:boolean)=>void;canWrite:boolean}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[status,setStatus]=useState<SellerApplicationStatus>('pending');
 const[apps,setApps]=useState<SellerApplication[]|null>(null);
 const[error,setError]=useState('');const[busyId,setBusyId]=useState('');
 const[reasons,setReasons]=useState<Record<string,string>>({});
 const[districtNames,setDistrictNames]=useState<Record<string,{ar:string;en?:string|null}>>({});const[categoryNames,setCategoryNames]=useState<Record<string,{ar:string;en?:string|null}>>({});
 const load=useCallback(async(s:SellerApplicationStatus)=>{
  setError('');
  try{const r=await api<{data:SellerApplication[];meta:{count:number}}>(`admin/seller-applications?status=${s}`);setApps(r.data);
   const govCodes=[...new Set(r.data.map(a=>a.governorateCode))];
   const maps=await Promise.all(govCodes.map(async code=>{try{const d=await api<{data:{code:string;nameAr:string; nameEn?:string|null}[]}>(`regions/governorates/${encodeURIComponent(code)}/districts`);return d.data.map(x=>[`${code}/${x.code}`,{ar:x.nameAr,en:x.nameEn}] as const)}catch{return[]}}));
   setDistrictNames(Object.fromEntries(maps.flat()));
  }catch(e){setApps([]);setError(e instanceof Error?e.message:tt('admin.app.could-not-load-seller-applications'))}
 },[]);
 useEffect(()=>{setApps(null);void load(status)},[status,load]);
 useEffect(()=>{api<{data:{id:string;nameAr:string; nameEn?:string|null}[]}>('catalog/categories').then(r=>setCategoryNames(Object.fromEntries(r.data.map(c=>[c.id,{ar:c.nameAr,en:c.nameEn}])))).catch(()=>undefined)},[]);
 async function decide(app:SellerApplication,action:SellerApplicationAction){
  const reason=(reasons[app.id]??'').trim();
  if(sellerApplicationActionNeedsReason(action)&&!reason){say(tt('admin.app.write-the-reason-first-it-reaches-the-seller', { v0: String(action==='reject'?tt('admin.app.rejection'):tt('admin.app.suspension')) }),true);return}
  if(action==='approve'&&!window.confirm(tt('admin.app.approve-store-as-a-seller-its-owner-will', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) })))return;
  if(action==='suspend'&&!window.confirm(tt('admin.app.suspend-store-it-will-receive-no-new-orders', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) })))return;
  setBusyId(app.id);
  try{await api(`admin/seller-applications/${encodeURIComponent(app.id)}/${action}`,{method:'POST',body:JSON.stringify(sellerApplicationActionNeedsReason(action)?{reasonAr:reason}:{})});
   say(action==='approve'?tt('admin.app.store-approved-as-a-seller', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) }):action==='reject'?tt('admin.app.application-rejected-and-the-reason-reached-its-owner', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) }):action==='suspend'?tt('admin.app.store-suspended', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) }):tt('admin.app.store-reactivated', { v0: String(dataText(app.storeNameAr, app.storeNameEn)) }));
   setReasons(r=>({...r,[app.id]:''}));await load(status);
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.could-not-carry-out-the-decision-try-again'),true)}
  finally{setBusyId('')}
 }
 const tagClass=(s:SellerApplicationStatus)=>s==='pending'?'tag warn':s==='approved'?'tag':s==='rejected'?'tag bad':'tag gold';
 return<div className="panel">
  <div className="panelHead"><h3>{tt('admin.app.seller-joining-applications')}</h3><span className="muted small">{tt('admin.app.admin-approval-is-required-before-a-seller-enters')}</span></div>
  <form className="filters" onSubmit={e=>e.preventDefault()}>
   <select aria-label={tt('admin.app.application-status-filter')} value={status} onChange={e=>setStatus(e.target.value as SellerApplicationStatus)}>
    {(Object.entries(SELLER_APPLICATION_LABEL) as [SellerApplicationStatus,string][]).map(([v,l])=><option key={v} value={v}>{l}</option>)}
   </select>
   <span className="muted small">{apps?tt('admin.app.applications-in-this-status', { v0: String(apps.length) }):''}</span><span/>
   <button type="button" className="btn ghost" onClick={()=>{setApps(null);void load(status)}}>{tt('admin.app.refresh-list')}</button>
  </form>
  {error?<div className="errorBox">{error}<br/><button className="btn small" onClick={()=>{setApps(null);void load(status)}}>{tt('admin.app.retry')}</button></div>
  :apps===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><div className="skel"/><p>{tt('admin.app.loading-seller-applications')}</p></div>
  :apps.length===0?<Empty text={status==='pending'?tt('admin.app.no-seller-applications-awaiting-review-now'):tt('admin.app.no-applications-in-status', { v0: String(SELLER_APPLICATION_LABEL[status]) })}/>
  :<div className="grid" style={{gridTemplateColumns:'repeat(auto-fill,minmax(320px,1fr))'}}>{apps.map(app=>{const actions=allowedSellerApplicationActions(app.status);const needsReason=actions.some(sellerApplicationActionNeedsReason);return(
   <article className="card" key={app.id}>
    <div className="actions" style={{justifyContent:'space-between'}}><b>{dataText(app.storeNameAr, app.storeNameEn)}</b><span className={tagClass(app.status)}>{SELLER_APPLICATION_LABEL[app.status]}</span></div>
    {app.storeNameEn&&<p className="muted small" style={{margin:'4px 0'}}>{app.storeNameEn}</p>}
    <p className="small" style={{margin:'4px 0'}}>{tt('admin.app.store-link')}<b dir="ltr">{app.slug}</b></p>
    <p className="small" style={{margin:'4px 0'}}>{govName(app.governorateCode)} — {districtNames[`${app.governorateCode}/${app.districtCode}`]?dataText(districtNames[`${app.governorateCode}/${app.districtCode}`].ar,districtNames[`${app.governorateCode}/${app.districtCode}`].en):app.districtCode}</p>
    <p className="small" style={{margin:'4px 0'}}>{tt('admin.app.category')}{app.categoryId?(categoryNames[app.categoryId]?dataText(categoryNames[app.categoryId].ar,categoryNames[app.categoryId].en):app.categoryId):tt('admin.app.not-specified')}</p>
    <p className="small" style={{margin:'4px 0'}}>{tt('admin.app.contact')}{app.contactName?`${app.contactName} · `:''}<span dir="ltr">{app.contactPhone}</span></p>
    {dataText(app.descriptionAr, app.descriptionEn)&&<p className="small" style={{margin:'4px 0'}}>{dataText(app.descriptionAr, app.descriptionEn)}</p>}
    <p className="muted small" style={{margin:'4px 0'}}>{tt('admin.app.submitted')}{dateTime(app.createdAt)}{app.reviewedAt?tt('admin.app.reviewed', { v0: String(dateTime(app.reviewedAt)) }):''}</p>
    {(app.status==='rejected'||app.status==='suspended')&&dataText(app.decisionReasonAr, app.decisionReasonEn)&&<p className="small" style={{margin:'4px 0'}}>{tt('admin.app.reason')}{app.status==='rejected'?tt('admin.app.rejection'):tt('admin.app.suspension')}: {dataText(app.decisionReasonAr, app.decisionReasonEn)}</p>}
    {canWrite&&needsReason&&<input placeholder={app.status==='pending'?tt('admin.app.rejection-reason-required-when-rejecting-reaches-the-seller'):tt('admin.app.suspension-reason-required-reaches-the-seller')} value={reasons[app.id]??''} onChange={e=>setReasons(r=>({...r,[app.id]:e.target.value}))} style={{marginTop:10}}/>}
    {canWrite&&actions.length>0&&<div className="actions" style={{marginTop:12}}>{actions.map(action=>(
     <button key={action} className={`btn small${action==='approve'||action==='reactivate'?' gold':' danger'}`}
      disabled={busyId===app.id||(sellerApplicationActionNeedsReason(action)&&!(reasons[app.id]??'').trim())}
      onClick={()=>void decide(app,action)}>{busyId===app.id?tt('admin.app.working'):SELLER_APPLICATION_ACTION_LABEL[action]}</button>))}
    </div>}
    {app.status==='rejected'&&<p className="muted small">{tt('admin.app.no-admin-action-here-the-applicant-can-edit')}</p>}
   </article>)})}</div>}
 </div>;
}

/** الدفعة 11: مراجعة إيصالات التحويل اليدوي وحسابات التحويل وتقرير المطابقة. */
function PaymentsSection({say,permissions}:{say:(t:string,e?:boolean)=>void;permissions?:string[]}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[status,setStatus]=useState<PaymentStatus|''>('RECEIPT_SUBMITTED');
 const[payments,setPayments]=useState<AdminPayment[]|null>(null);
 const[selected,setSelected]=useState<AdminPayment|null>(null);
 const[report,setReport]=useState<ManualTransferReport|null>(null);
 const[accounts,setAccounts]=useState<TransferAccount[]|null>(null);
 const[error,setError]=useState('');const[busy,setBusy]=useState('');
 const load=useCallback(async()=>{
  setError('');
  try{
   const[p,r,a]=await Promise.all([
    api<{data:AdminPayment[]}>(`admin/payments${status?`?status=${status}`:''}`),
    (hasPerm(permissions,'finance:read')||hasPerm(permissions,'reports:read'))?api<{data:ManualTransferReport}>('admin/reports/manual-transfer'):Promise.resolve({data:null as never}),
    api<{data:TransferAccount[]}>('admin/manual-transfer/accounts'),
   ]);
   setPayments(p.data);setReport(r.data);setAccounts(a.data);
   setSelected(sel=>sel?(p.data.find(x=>x.id===sel.id)??sel):sel);
  }catch(e){setPayments([]);setError(e instanceof Error?e.message:tt('admin.app.could-not-load-transfer-payments'))}
 },[status,permissions]);
 useEffect(()=>{setPayments(null);void load()},[load]);
 async function maintenance(kind:'expire'|'cleanup'){
  setBusy(kind);
  try{
   if(kind==='expire'){const r=await api<{data:{expired:number}}> ('admin/payments/expire-due',{method:'POST',body:'{}'});say(r.data.expired?tt('admin.app.expired-payments-and-released-their-stock', { v0: String(r.data.expired) }):tt('admin.app.no-expired-payments-now'))}
   else{const r=await api<{data:{expiredIntents:number;cleanedQuarantine:number;missingReceiptFiles:number}}> ('admin/payment-receipts/cleanup',{method:'POST',body:'{}'});say(tt('admin.app.receipt-cleanup-expired-intents-quarantined-deleted-missing-files', { v0: String(r.data.expiredIntents), v1: String(r.data.cleanedQuarantine), v2: String(r.data.missingReceiptFiles) }))}
   await load();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.maintenance-failed'),true)}finally{setBusy('')}
 }
 return<>
  <div className="panel">
   <div className="panelHead"><h3>{tt('admin.app.manual-transfer-payments')}</h3><span className="muted small">{tt('admin.app.documented-human-review-of-the-receipt-amount-and')}</span></div>
   <form className="filters" onSubmit={e=>e.preventDefault()}>
    <select aria-label={tt('admin.app.payment-status-filter')} value={status} onChange={e=>setStatus(e.target.value as PaymentStatus|'')}>
     <option value="">{tt('admin.app.all-statuses')}</option>
     {(Object.entries(PAYMENT_STATUS_LABEL) as [PaymentStatus,string][]).map(([v,l])=><option key={v} value={v}>{l}</option>)}
    </select>
    <span className="muted small">{payments?tt('admin.app.payments-in-this-filter', { v0: String(payments.length) }):''}</span>
    <span className="actions">
     <button hidden={!hasPerm(permissions,'payments:review')} type="button" className="btn ghost small" disabled={!!busy} onClick={()=>void maintenance('expire')}>{tt('admin.app.expire-due-deadlines')}</button>
     <button hidden={!hasPerm(permissions,'payments:review')} type="button" className="btn ghost small" disabled={!!busy} onClick={()=>void maintenance('cleanup')}>{tt('admin.app.clean-up-receipt-intents')}</button>
     <button type="button" className="btn ghost small" onClick={()=>{setPayments(null);void load()}}>{tt('admin.app.refresh')}</button>
    </span>
   </form>
   {error?<div className="errorBox">{error}<br/><button className="btn small" onClick={()=>void load()}>{tt('admin.app.retry')}</button></div>
   :payments===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><div className="skel"/><p>{tt('admin.app.loading-transfer-payments')}</p></div>
   :payments.length===0?<Empty text={status==='RECEIPT_SUBMITTED'?tt('admin.app.no-receipts-awaiting-review-now'):tt('admin.app.no-transfer-payments-in-this-filter')}/>
   :<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.order')}</th><th scope="col">{tt('admin.app.customer')}</th><th scope="col">{tt('admin.app.status')}</th><th scope="col">{tt('admin.app.due-3')}</th><th scope="col">{tt('admin.app.declared')}</th><th scope="col">{tt('admin.app.transfer-account-snapshot')}</th><th scope="col">{tt('admin.app.deadline')}</th><th scope="col"></th></tr></thead><tbody>
     {payments.map(p=><tr key={p.id}>
      <td><b>{p.orderNumber}</b><br/><span className="muted small">{ORDER_LABEL[p.orderStatus]}</span></td>
      <td>{p.customerName??'—'}<br/><span className="muted small" dir="ltr">{p.customerPhone??''}</span></td>
      <td><span className={`tag${p.status==='REJECTED'||p.status==='EXPIRED'?' bad':p.status==='RECEIPT_SUBMITTED'||p.status==='UNDER_REVIEW'||p.status==='REFUND_PENDING'?' warn':''}`}>{PAYMENT_STATUS_LABEL[p.status]}</span></td>
      <td><b>{yer(p.amountYer)}</b></td>
      <td>{p.declaredAmountYer===null?'—':<>{yer(p.declaredAmountYer)}{p.amountMatches===false&&<><br/><span className="tag bad">{tt('admin.app.does-not-match-the-due-amount')}</span></>}</>}</td>
      <td>{dataText(p.instructions.providerNameAr, p.instructions.providerNameEn)}{p.instructions.isDemo&&<span className="tag gold" style={{marginInlineStart:6}}>{tt('admin.app.demo')}</span>}<br/><span className="muted small" dir="ltr">{p.instructions.accountNumberDisplay}</span></td>
      <td className="small">{dateTime(p.expiresAt)}</td>
      <td><button className="btn small" onClick={()=>setSelected(p)}>{tt('admin.app.review')}</button></td>
     </tr>)}
    </tbody></table></div>}
  </div>

  {report&&<div className="panel"><div className="panelHead"><h3>{tt('admin.app.manual-transfer-report-reconciliation')}</h3><span className={`tag${reconciliationAllTrue(report)?'':' bad'}`}>{reconciliationAllTrue(report)?tt('admin.app.reconciliation-is-sound'):tt('admin.app.reconciliation-needs-checking')}</span></div>
   <div className="grid cards">
    <Metric label={tt('admin.app.approved-received')} value={yer(report.totals.receivedYer)} hint={tt('admin.app.manual-transfer-received-ledger-movements')}/>
    <Metric label={tt('admin.app.held')} value={yer(report.totals.heldYer)} hint={tt('admin.app.after-reversals')}/>
    <Metric label={tt('admin.app.refund-outstanding')} value={yer(report.totals.refundOutstandingYer)} hint={tt('admin.app.due-executed', { v0: String(yer(report.totals.refundDueYer)), v1: String(yer(report.totals.refundPaidYer)) })}/>
    <Metric label={tt('admin.app.approved-or-beyond-payments')} value={yer(report.totals.approvedOrBeyondYer)} hint="APPROVED + REFUND_PENDING + REFUNDED"/>
   </div>
   <div className="kv" style={{marginTop:14}}>
    {Object.entries(report.reconciliation).map(([k,v])=><div key={k}><small>{RECONCILIATION_LABEL[k]??k}</small><b>{v?tt('admin.app.matches'):tt('admin.app.does-not-match')}</b></div>)}
    {(Object.entries(PAYMENT_STATUS_LABEL) as [PaymentStatus,string][]).map(([s,l])=><div key={s}><small>{l}</small>{report.byStatus[s]?tt('admin.app.payments', { v0: String(report.byStatus[s].count), v1: String(yer(report.byStatus[s].amountYer)) }):'0'}</div>)}
   </div>
   <p className="muted small">{dataText(report.noteAr, report.noteEn)} {tt('admin.app.this-report-does-not-mix-with-cod-collection')}</p>
  </div>}

  <TransferAccountsPanel accounts={accounts} reload={load} say={say} canWrite={hasPerm(permissions,'staff:manage')}/>
  {selected&&<PaymentReviewModal payment={selected} close={()=>setSelected(null)} reload={load} say={say} setPayment={setSelected} permissions={permissions}/>}
 </>;
}

function PaymentReviewModal({payment:p,close,reload,say,setPayment,permissions}:{payment:AdminPayment;close:()=>void;reload:()=>Promise<void>;say:(t:string,e?:boolean)=>void;setPayment:(p:AdminPayment)=>void;permissions?:string[]}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[reason,setReason]=useState('');const[note,setNote]=useState('');const[refundReference,setRefundReference]=useState('');
 const[busy,setBusy]=useState<PaymentAction|''>('');
 const current=p.receipts.find(r=>r.id===p.currentReceiptId)??p.receipts[p.receipts.length-1];
 async function act(action:PaymentAction){
  if(paymentActionNeedsReason(action)&&reason.trim().length<3){say(tt('admin.app.write-a-clear-reason-first-it-reaches-the'),true);return}
  if(action==='refund-paid'&&!refundReference.trim()){say(tt('admin.app.write-the-refund-execution-reference-first'),true);return}
  if(action==='approve'&&p.amountMatches!==true){say(tt('admin.app.the-declared-amount-does-not-exactly-match-the'),true);return}
  if(action==='approve'&&!window.confirm(tt('admin.app.approve-payment-for-order-for-make-sure-you', { v0: String(p.orderNumber), v1: String(yer(p.amountYer)) })))return;
  if(action==='reject'&&!window.confirm(tt('admin.app.reject-the-receipt-for-order-and-send-the', { v0: String(p.orderNumber) })))return;
  setBusy(action);
  try{
   const body:Record<string,string>={};
   if(action==='approve'&&note.trim())body.note=note.trim();
   if(paymentActionNeedsReason(action))body.reason=reason.trim();
   if(action==='refund-paid')body.refundReference=refundReference.trim();
   const r=await api<{data:AdminPayment}>(`admin/payments/${p.id}/${action}`,{method:'POST',headers:{'idempotency-key':`admin-${action}-${p.id}-${Date.now()}-${Math.random().toString(36).slice(2,10)}`},body:JSON.stringify(body)});
   setPayment(r.data);setReason('');setNote('');setRefundReference('');
   say(action==='start-review'?tt('admin.app.your-review-has-started-you-are-the-reviewer'):action==='approve'?tt('admin.app.payment-approved-and-posted-to-the-ledger-the'):action==='reject'?tt('admin.app.receipt-rejected-and-the-reason-reached-the-customer'):action==='refund-pending'?tt('admin.app.refund-is-now-due-with-documented-reversing-movements'):tt('admin.app.refund-executed-and-posted-with-its-reference'));
   await reload();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.payment-action-failed'),true)}
  finally{setBusy('')}
 }
 const actions=allowedPaymentActions(p.status).filter(a=>(a==='refund-pending'||a==='refund-paid')?hasPerm(permissions,'payments:refund'):hasPerm(permissions,'payments:review'));
 const modalRef=useModalA11y(close);
 return<div className="modalBack" onClick={close}><div className="modal" ref={modalRef} role="dialog" aria-modal="true" aria-label={tt('admin.app.review-payment-for-order', { v0: String(p.orderNumber) })} tabIndex={-1} onClick={e=>e.stopPropagation()}>
  <div className="modalHead"><div><h3>{tt('admin.app.order-payment')}{p.orderNumber}</h3><p className="muted">{p.customerName??tt('admin.app.customer-2')} — <span dir="ltr">{p.customerPhone??''}</span> {tt('admin.app.order-status-2')}{ORDER_LABEL[p.orderStatus]}</p></div><button className="close" onClick={close} aria-label={tt('admin.app.close-dialog')}>×</button></div>
  <div className="kv">
   <div><small>{tt('admin.app.payment-status')}</small><b>{PAYMENT_STATUS_LABEL[p.status]}</b></div>
   <div><small>{tt('admin.app.due-amount')}</small><b>{yer(p.amountYer)}</b></div>
   <div><small>{tt('admin.app.declared-amount')}</small><b>{p.declaredAmountYer===null?'—':yer(p.declaredAmountYer)}</b>{p.amountMatches===false&&<span className="tag bad" style={{marginInlineStart:6}}>{tt('admin.app.short-over-no-approval')}</span>}{p.amountMatches===true&&<span className="tag" style={{marginInlineStart:6}}>{tt('admin.app.exact-match')}</span>}</div>
   <div><small>{tt('admin.app.sender-name')}</small>{p.senderName??'—'}</div>
   <div><small>{tt('admin.app.transfer-reference')}</small>{p.transferReference?<span dir="ltr">{p.transferReference}</span>:'—'}</div>
   <div><small>{tt('admin.app.payment-deadline')}</small>{dateTime(p.expiresAt)}</div>
   <div><small>{tt('admin.app.attempts')}</small>{p.attemptsUsed} {tt('admin.app.of')}{p.maxAttempts}</div>
   {p.reviewedByUserId&&<div><small>{tt('admin.app.reviewer')}</small>{p.reviewedByUserId}{p.reviewedAt?` · ${dateTime(p.reviewedAt)}`:''}</div>}
   {p.rejectionReason&&<div><small>{tt('admin.app.rejection-reason')}</small>{p.rejectionReason}</div>}
   {p.refundReason&&<div><small>{tt('admin.app.refund-reason')}</small>{p.refundReason}</div>}
   {p.refundReference&&<div><small>{tt('admin.app.refund-execution-reference')}</small><span dir="ltr">{p.refundReference}</span></div>}
  </div>
  <h4>{tt('admin.app.transfer-details-as-the-customer-saw-them-order')}</h4>
  <div className="card">
   {p.instructions.isDemo&&<p><span className="tag gold">{tt('admin.app.labelled-demo-account-no-real-money')}</span></p>}
   <p>{dataText(p.instructions.providerNameAr, p.instructions.providerNameEn)} {tt('admin.app.in-the-name-of')}{p.instructions.accountHolderName} {tt('admin.app.number')}<b dir="ltr">{p.instructions.accountNumberDisplay}</b></p>
   <p className="muted small">{dataText(p.instructions.instructionsAr, p.instructions.instructionsEn)}</p>
  </div>
  <h4>{tt('admin.app.receipts')}{p.receipts.length})</h4>
  {p.receipts.length===0?<Empty text={tt('admin.app.no-receipt-submitted-yet')}/>:p.receipts.map(r=><div key={r.id} className="card" style={{marginBottom:10,outline:r.id===current?.id?'2px solid var(--gold,#c9a227)':'none'}}>
   <div className="actions" style={{justifyContent:'space-between'}}><b>{tt('admin.app.attempt')}{r.attemptNumber}{r.id===current?.id?tt('admin.app.current'):''}</b><span className="tag">{RECEIPT_STATUS_LABEL[r.status]??r.status}</span></div>
   <p className="small">{yer(r.declaredAmountYer)}{r.senderName?` · ${r.senderName}`:''}{r.transferReference?<> {tt('admin.app.reference')}<span dir="ltr">{r.transferReference}</span></>:''} · {r.uploadedAt?dateTime(r.uploadedAt):dateTime(r.createdAt)}</p>
   {r.rejectionReason&&<p className="small">{tt('admin.app.rejection-reason-2')}{r.rejectionReason}</p>}
   {r.url&&<a href={receiptSrc(r.url)} target="_blank" rel="noreferrer"><img src={receiptSrc(r.url)} alt={tt('admin.app.receipt-attempt-for-order-open-the-full-image', { v0: String(r.attemptNumber), v1: String(p.orderNumber) })} width={800} height={600} loading="lazy" decoding="async" style={{width:'100%',height:'auto',aspectRatio:'4 / 3',objectFit:'contain',maxHeight:420,borderRadius:12,marginTop:8}}/></a>}
   <p className="muted small">{tt('admin.app.short-private-signed-link-the-image-is-re')}</p>
  </div>)}
  {actions.length>0?<>
   <h4>{tt('admin.app.review-decision')}</h4>
   {actions.includes('approve')&&<div className="field"><label>{tt('admin.app.approval-note-optional')}</label><input value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('admin.app.example-i-matched-the-receipt-amount-and-reference')}/></div>}
   {actions.some(paymentActionNeedsReason)&&<div className="field"><label>{tt('admin.app.reason-required-for-rejection-and-refund-reaches-the')}</label><input value={reason} onChange={e=>setReason(e.target.value)} placeholder={tt('admin.app.clear-reason-for-the-customer')}/></div>}
   {actions.includes('refund-paid')&&<div className="field"><label>{tt('admin.app.refund-execution-reference-required')}</label><input dir="ltr" value={refundReference} onChange={e=>setRefundReference(e.target.value)} placeholder={tt('admin.app.refund-transaction-number')}/></div>}
   <div className="actions">
    {actions.map(a=><button key={a} className={`btn small${a==='approve'||a==='refund-paid'?' gold':a==='reject'?' danger':' ghost'}`}
     disabled={!!busy||(a==='approve'&&p.amountMatches!==true)||(paymentActionNeedsReason(a)&&reason.trim().length<3)||(a==='refund-paid'&&!refundReference.trim())}
     onClick={()=>void act(a)}>{busy===a?tt('admin.app.working'):PAYMENT_ACTION_LABEL[a]}</button>)}
   </div>
   {p.status==='UNDER_REVIEW'&&<p className="muted small">{tt('admin.app.only-the-reviewer-who-started-the-review-may')}</p>}
  </>:<p className="muted small">{tt('admin.app.no-admin-action-available-in-status')}{PAYMENT_STATUS_LABEL[p.status]}».</p>}
  <h4>{tt('admin.app.payment-audit-log')}</h4>
  <div className="timeline">{p.auditLog.map(a=><div key={a.id}><b>{PAYMENT_AUDIT_LABEL[a.action]??a.action}</b> <span className="muted small">{dateTime(a.at)} — {a.actorRole} {a.actorUserId}{a.reason?` — ${a.reason}`:''}</span></div>)}</div>
 </div></div>;
}

function TransferAccountsPanel({accounts,reload,say,canWrite}:{accounts:TransferAccount[]|null;reload:()=>Promise<void>;say:(t:string,e?:boolean)=>void;canWrite:boolean}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const empty:TransferAccountForm={code:'',providerNameAr:'',providerNameEn:'',accountHolderName:'',accountNumberDisplay:'',instructionsAr:'',instructionsEn:'',isDemo:false,isActive:true,sortOrder:'1'};
 const[form,setForm]=useState<TransferAccountForm>(empty);
 const[editing,setEditing]=useState<TransferAccount|null>(null);
 const[busy,setBusy]=useState(false);
 const set=(k:keyof TransferAccountForm,v:string|boolean)=>setForm(f=>({...f,[k]:v}));
 async function submit(){
  if(!isValidAccountCode(form.code)){say(tt('admin.app.account-code-must-be-lowercase-english-letters-digits'),true);return}
  setBusy(true);
  try{
   if(editing)await api(`admin/manual-transfer/accounts/${editing.id}`,{method:'PATCH',body:JSON.stringify(buildTransferAccountBody(form))});
   else await api('admin/manual-transfer/accounts',{method:'POST',body:JSON.stringify(buildTransferAccountBody(form))});
   say(editing?tt('admin.app.transfer-account-updated-old-order-snapshots-do-not'):tt('admin.app.transfer-account-added-and-available-to-customers-if'));
   setForm(empty);setEditing(null);await reload();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.could-not-save-the-transfer-account'),true)}finally{setBusy(false)}
 }
 async function toggle(a:TransferAccount){
  setBusy(true);
  try{await api(`admin/manual-transfer/accounts/${a.id}`,{method:'PATCH',body:JSON.stringify({isActive:!a.isActive})});
   say(a.isActive?tt('admin.app.account-disabled-it-no-longer-appears-for-new'):tt('admin.app.account-enabled-for-new-orders'));await reload();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.could-not-change-the-account-status'),true)}finally{setBusy(false)}
 }
 return<div className="panel">
  <div className="panelHead"><h3>{tt('admin.app.manual-transfer-accounts')}</h3><span className="muted small">{tt('admin.app.only-admin-adds-them-no-default-accounts-and')}</span></div>
  {accounts===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><p>{tt('admin.app.loading-accounts')}</p></div>
  :accounts.length===0?<Empty text={tt('admin.app.no-transfer-accounts-yet-manual-transfer-is-unavailable')}/>
  :<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.provider')}</th><th scope="col">{tt('admin.app.account-name')}</th><th scope="col">{tt('admin.app.display-number')}</th><th scope="col">{tt('admin.app.code')}</th><th scope="col">{tt('admin.app.status')}</th><th scope="col">{tt('admin.app.action')}</th></tr></thead><tbody>
    {accounts.map(a=><tr key={a.id}>
     <td><b>{dataText(a.providerNameAr, a.providerNameEn)}</b>{a.isDemo&&<span className="tag gold" style={{marginInlineStart:6}}>{tt('admin.app.demo')}</span>}<br/><span className="muted small">{dataText(a.instructionsAr, a.instructionsEn)}</span></td>
     <td>{a.accountHolderName}</td>
     <td dir="ltr">{a.accountNumberDisplay}</td>
     <td dir="ltr">{a.code}</td>
     <td><span className={`tag${a.isActive?'':' warn'}`}>{a.isActive?tt('admin.app.active'):tt('admin.app.disabled')}</span></td>
     <td>{canWrite?<span className="actions">
      <button className="btn ghost small" disabled={busy} onClick={()=>{setEditing(a);setForm({code:a.code,providerNameAr:a.providerNameAr,providerNameEn:a.providerNameEn??'',accountHolderName:a.accountHolderName,accountNumberDisplay:a.accountNumberDisplay,instructionsAr:a.instructionsAr,instructionsEn:a.instructionsEn??'',isDemo:a.isDemo,isActive:a.isActive,sortOrder:String(a.sortOrder)})}}>{tt('admin.app.edit')}</button>
      <button className="btn ghost small" disabled={busy} onClick={()=>void toggle(a)}>{a.isActive?tt('admin.app.disable'):tt('admin.app.enable')}</button>
     </span>:<span className="muted small">{tt('admin.app.view-only')}</span>}</td>
    </tr>)}
   </tbody></table></div>}
  {canWrite?<form onSubmit={e=>{e.preventDefault();void submit()}} style={{marginTop:16}}>
   <h4>{editing?tt('admin.app.edit-account', { v0: String(dataText(editing.providerNameAr, editing.providerNameEn)) }):tt('admin.app.add-transfer-account')}</h4>
   <div className="grid" style={{gridTemplateColumns:'repeat(auto-fit,minmax(220px,1fr))'}}>
    <div className="field"><label>{tt('admin.app.account-code-lowercase-english-and-hyphens')}</label><input dir="ltr" required value={form.code} onChange={e=>set('code',e.target.value)} placeholder="sanaa-bank-main"/></div>
    <div className="field"><label>{tt('admin.app.provider-name-in-arabic')}</label><input required value={form.providerNameAr} onChange={e=>set('providerNameAr',e.target.value)} placeholder={tt('admin.app.bank-or-wallet-name')}/></div>
    <div className="field"><label>{tt('admin.app.provider-name-in-english')}</label><input required value={form.providerNameEn} onChange={e=>set('providerNameEn',e.target.value)} placeholder="Provider name"/></div>
    <div className="field"><label>{tt('admin.app.account-holder-name')}</label><input required value={form.accountHolderName} onChange={e=>set('accountHolderName',e.target.value)}/></div>
    <div className="field"><label>{tt('admin.app.account-number-for-display')}</label><input dir="ltr" required value={form.accountNumberDisplay} onChange={e=>set('accountNumberDisplay',e.target.value)} placeholder={tt('admin.app.number-the-customer-transfers-to')}/></div>
    <div className="field"><label>{tt('admin.app.display-order')}</label><input dir="ltr" inputMode="numeric" type="number" min="0" value={form.sortOrder} onChange={e=>set('sortOrder',e.target.value)}/></div>
   </div>
   <div className="field"><label>{tt('admin.app.transfer-instructions-in-arabic')}</label><input required value={form.instructionsAr} onChange={e=>set('instructionsAr',e.target.value)} placeholder={tt('admin.app.transfer-the-exact-amount-write-the-order-number')}/></div>
   <div className="field"><label>{tt('admin.app.transfer-instructions-in-english')}</label><input required value={form.instructionsEn} onChange={e=>set('instructionsEn',e.target.value)} placeholder="Transfer the exact amount and upload the receipt"/></div>
   <div className="actions" style={{margin:'10px 0'}}>
    <label className="small"><input type="checkbox" style={{width:'auto'}} checked={form.isActive} onChange={e=>set('isActive',e.target.checked)}/> {tt('admin.app.active-and-available-to-customers')}</label>
    <label className="small"><input type="checkbox" style={{width:'auto'}} checked={form.isDemo} onChange={e=>set('isDemo',e.target.checked)}/> {tt('admin.app.labelled-demo-account-no-real-money-to-it')}</label>
   </div>
   <div className="actions">
    <button className="btn gold" type="submit" disabled={busy}>{busy?tt('admin.app.saving'):editing?tt('admin.app.save-edit'):tt('admin.app.add-account')}</button>
    {editing&&<button className="btn ghost" type="button" disabled={busy} onClick={()=>{setEditing(null);setForm(empty)}}>{tt('admin.app.cancel-editing')}</button>}
   </div>
   <p className="muted small">{tt('admin.app.never-write-passwords-keys-or-secrets-here-unknown')}</p>
  </form>:<p className="muted small">{tt('admin.app.adding-and-editing-transfer-accounts-is-for-the')}</p>}
 </div>;
}

/** الدفعة 12: مستحقات البائعين وتسوياتهم وعمولاتهم وتقرير المطابقة. */
function SellerSettlementsSection({say,permissions}:{say:(t:string,e?:boolean)=>void;permissions?:string[]}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[payables,setPayables]=useState<SellerPayable[]|null>(null);
 const[settlements,setSettlements]=useState<SellerSettlement[]|null>(null);
 const[report,setReport]=useState<SellerFinanceReport|null>(null);
 const[rules,setRules]=useState<CommissionRule[]|null>(null);
 const[selected,setSelected]=useState<SellerSettlement|null>(null);
 const[checked,setChecked]=useState<Record<string,string>>({});
 const[error,setError]=useState('');const[busy,setBusy]=useState('');
 const load=useCallback(async()=>{
  setError('');
  try{
   const[p,s,r,c]=await Promise.all([
    api<{data:SellerPayable[]}>('admin/seller-payables'),
    api<{data:SellerSettlement[]}>('admin/seller-settlements'),
    api<{data:SellerFinanceReport}>('admin/reports/seller-settlements'),
    api<{data:CommissionRule[]}>('admin/commission-rules'),
   ]);
   setPayables(p.data);setSettlements(s.data);setReport(r.data);setRules(c.data);
   setSelected(sel=>sel?(s.data.find(x=>x.id===sel.id)??sel):sel);
  }catch(e){setPayables([]);setError(e instanceof Error?e.message:tt('admin.app.could-not-load-seller-settlements'))}
 },[]);
 useEffect(()=>{void load()},[load]);
 const available=(payables??[]).filter(p=>(p.status==='AVAILABLE'||p.status==='HELD')&&p.remainingYer>0);
 const chosen=available.filter(p=>checked[p.id]!==undefined);
 const chosenSeller=chosen[0]?.sellerId;
 async function create(){
  if(chosen.length===0){say(tt('admin.app.choose-at-least-one-available-payable'),true);return}
  if(chosen.some(p=>p.sellerId!==chosenSeller)){say(tt('admin.app.a-settlement-is-for-one-seller-only-choose'),true);return}
  const items=chosen.map(p=>{
   const raw=checked[p.id].trim();
   return raw?{payableId:p.id,amountYer:Number(raw)}:{payableId:p.id};
  });
  if(items.some(i=>i.amountYer!==undefined&&(!Number.isInteger(i.amountYer)||i.amountYer<=0))){say(tt('admin.app.invalid-partial-amount'),true);return}
  setBusy('create');
  try{
   const r=await api<{data:SellerSettlement}>('admin/seller-settlements',{method:'POST',headers:{'idempotency-key':`admin-settlement-${Date.now()}-${Math.random().toString(36).slice(2,10)}`},body:JSON.stringify({sellerId:chosenSeller,items})});
   say(tt('admin.app.settlement-draft-created-with-net', { v0: String(yer(r.data.netYer)) }));setChecked({});setSelected(r.data);await load();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.could-not-create-the-settlement'),true)}finally{setBusy('')}
 }
 return<>
  <div className="panel">
   <div className="panelHead"><h3>{tt('admin.app.seller-payables')}</h3><span className="muted small">{tt('admin.app.each-seller-s-gross-sales-from-delivered-orders')}</span></div>
   {error?<div className="errorBox">{error}<br/><button className="btn small" onClick={()=>void load()}>{tt('admin.app.retry')}</button></div>
   :payables===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><div className="skel"/><p>{tt('admin.app.loading-payables')}</p></div>
   :payables.length===0?<Empty text={tt('admin.app.no-payables-yet-calculated-when-an-order-is')}/>
   :<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col"></th><th scope="col">{tt('admin.app.seller')}</th><th scope="col">{tt('admin.app.order')}</th><th scope="col">{tt('admin.app.method')}</th><th scope="col">{tt('admin.app.gross')}</th><th scope="col">{tt('admin.app.commission-snapshot')}</th><th scope="col">{tt('admin.app.net')}</th><th scope="col">{tt('admin.app.paid-held-remaining')}</th><th scope="col">{tt('admin.app.status')}</th><th scope="col">{tt('admin.app.optional-partial-amount')}</th></tr></thead><tbody>
     {payables.map(p=><tr key={p.id}>
      <td>{(p.status==='AVAILABLE'||p.status==='HELD')&&p.remainingYer>0&&<input type="checkbox" aria-label={tt('admin.app.select-payable', { v0: String(p.orderNumber) })} style={{width:'auto'}} checked={checked[p.id]!==undefined} onChange={e=>setChecked(prev=>{const next={...prev};if(e.target.checked)next[p.id]='';else delete next[p.id];return next})}/>}</td>
      <td>{dataText(p.sellerNameAr, p.sellerNameEn)}{p.sellerIsDemo&&<span className="tag gold" style={{marginInlineStart:6}}>{tt('admin.app.demo')}</span>}</td>
      <td><b>{p.orderNumber}</b><br/><span className="muted small">{dateTime(p.deliveredAt)}</span></td>
      <td>{PAYMENT_METHOD_LABEL[p.paymentMethod]}</td>
      <td>{yer(p.grossYer)}</td>
      <td>{yer(p.commissionYer)}<br/><span className="muted small">{p.commissionPercentBps/100}%{p.commissionFixedYer?` + ${yer(p.commissionFixedYer)}`:''}</span></td>
      <td><b>{yer(p.netYer)}</b></td>
      <td className="small">{yer(p.paidYer)} / {yer(p.heldYer)} / <b>{yer(p.remainingYer)}</b></td>
      <td><span className={`tag${p.status==='REVERSED'?' bad':p.status==='PENDING'||p.status==='HELD'?' warn':''}`}>{PAYABLE_STATUS_LABEL[p.status]}</span></td>
      <td>{checked[p.id]!==undefined&&<input inputMode="numeric" placeholder={tt('admin.app.full-2', { v0: String(p.remainingYer) })} value={checked[p.id]} onChange={e=>setChecked(prev=>({...prev,[p.id]:e.target.value}))}/>}</td>
     </tr>)}
    </tbody></table></div>}
   <div className="actions" style={{marginTop:14}}>
    <button className="btn" disabled={!!busy||chosen.length===0} onClick={()=>void create()}>{tt('admin.app.assemble-settlement-draft')}{chosen.length})</button>
    <button className="btn ghost small" onClick={()=>void load()}>{tt('admin.app.refresh')}</button>
    <span className="muted small">{tt('admin.app.empty-partial-amount-means-the-full-remaining-a')}</span>
   </div>
  </div>

  <div className="panel">
   <div className="panelHead"><h3>{tt('admin.app.settlements')}</h3><span className="muted small">{tt('admin.app.draft-awaiting-approval-approved-paying-out-paid-with')}</span></div>
   {settlements===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><p>{tt('admin.app.loading-settlements')}</p></div>
   :settlements.length===0?<Empty text={tt('admin.app.no-settlements-yet')}/>
   :<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.seller')}</th><th scope="col">{tt('admin.app.status')}</th><th scope="col">{tt('admin.app.gross')}</th><th scope="col">{tt('admin.app.commission')}</th><th scope="col">{tt('admin.app.net')}</th><th scope="col">{tt('admin.app.items-2')}</th><th scope="col">{tt('admin.app.payout-reference')}</th><th scope="col"></th></tr></thead><tbody>
     {settlements.map(s=><tr key={s.id}>
      <td>{dataText(s.sellerNameAr, s.sellerNameEn)}{s.sellerIsDemo&&<span className="tag gold" style={{marginInlineStart:6}}>{tt('admin.app.demo')}</span>}<br/><span className="muted small">{dateTime(s.createdAt)}</span></td>
      <td><span className={`tag${s.status==='REJECTED'||s.status==='CANCELLED'||s.status==='REVERSED'?' bad':s.status==='PENDING_APPROVAL'||s.status==='PROCESSING'?' warn':''}`}>{SETTLEMENT_STATUS_LABEL[s.status]}</span></td>
      <td>{yer(s.grossYer)}</td><td>{yer(s.commissionYer)}</td><td><b>{yer(s.netYer)}</b></td>
      <td>{s.items.filter(i=>i.status==='included').length}</td>
      <td className="small">{s.payoutReference??'—'}{s.paidAt&&<><br/>{dateTime(s.paidAt)}</>}</td>
      <td><button className="btn small" onClick={()=>setSelected(s)}>{tt('admin.app.review')}</button></td>
     </tr>)}
    </tbody></table></div>}
  </div>

  {report&&<div className="panel"><div className="panelHead"><h3>{tt('admin.app.seller-settlement-reconciliation-report')}</h3><span className={`tag${financeReconciliationAllTrue(report)?'':' bad'}`}>{financeReconciliationAllTrue(report)?tt('admin.app.reconciliation-is-sound'):tt('admin.app.reconciliation-needs-checking')}</span></div>
   <div className="grid cards">
    <Metric label={tt('admin.app.total-delivered-sales')} value={yer(report.totals.grossSalesYer)} hint={tt('admin.app.cod-transfer', { v0: String(yer(report.totals.byMethod.cod.grossYer)), v1: String(yer(report.totals.byMethod.manualTransfer.grossYer)) })}/>
    <Metric label={tt('admin.app.platform-commissions')} value={yer(report.totals.commissionYer)} hint={tt('admin.app.0-by-default-until-the-owner-s-decision')}/>
    <Metric label={tt('admin.app.net-payables')} value={yer(report.totals.netPayableYer)} hint={tt('admin.app.pending-available', { v0: String(yer(report.totals.pendingYer)), v1: String(yer(report.totals.availableYer)) })}/>
    <Metric label={tt('admin.app.held-paid')} value={`${yer(report.totals.heldYer)} / ${yer(report.totals.paidYer)}`} hint={tt('admin.app.reversed-net-debt-outstanding', { v0: String(yer(report.totals.reversedNetYer)), v1: String(yer(report.totals.debitOutstandingYer)) })}/>
   </div>
   {report.perSeller.length>0&&<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')} style={{marginTop:14}}><table><thead><tr><th scope="col">{tt('admin.app.seller')}</th><th scope="col">{tt('admin.app.gross')}</th><th scope="col">{tt('admin.app.commission')}</th><th scope="col">{tt('admin.app.net')}</th><th scope="col">{tt('admin.app.pending')}</th><th scope="col">{tt('admin.app.available')}</th><th scope="col">{tt('admin.app.held-2')}</th><th scope="col">{tt('admin.app.paid')}</th><th scope="col">{tt('admin.app.debt-outstanding')}</th></tr></thead><tbody>
    {report.perSeller.map(r=><tr key={r.sellerId}><td>{dataText(r.sellerNameAr, r.sellerNameEn)}</td><td>{yer(r.grossSalesYer)}</td><td>{yer(r.commissionYer)}</td><td><b>{yer(r.netPayableYer)}</b></td><td>{yer(r.pendingYer)}</td><td>{yer(r.availableYer)}</td><td>{yer(r.heldYer)}</td><td>{yer(r.paidYer)}</td><td>{yer(r.debitOutstandingYer)}</td></tr>)}
   </tbody></table></div>}
   <div className="kv" style={{marginTop:14}}>
    {Object.entries(report.reconciliation).map(([k,v])=><div key={k}><small>{SETTLEMENT_RECONCILIATION_LABEL[k]??k}</small><b>{v?tt('admin.app.matches'):tt('admin.app.does-not-match')}</b></div>)}
   </div>
   <p className="muted small">{dataText(report.platform.noteAr, report.platform.noteEn)}. {dataText(report.noteAr, report.noteEn)}</p>
  </div>}

  <CommissionRulesPanel rules={rules} reload={load} say={say} canWrite={hasPerm(permissions,'staff:manage')}/>
  {selected&&<SettlementReviewModal settlement={selected} close={()=>setSelected(null)} reload={load} say={say} setSettlement={setSelected}/>}
 </>;
}

function SettlementReviewModal({settlement:s,close,reload,say,setSettlement}:{settlement:SellerSettlement;close:()=>void;reload:()=>Promise<void>;say:(t:string,e?:boolean)=>void;setSettlement:(s:SellerSettlement)=>void}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[reason,setReason]=useState('');const[note,setNote]=useState('');const[reference,setReference]=useState('');
 const[busy,setBusy]=useState<SettlementAction|''>('');
 async function act(action:SettlementAction){
  if(settlementActionNeedsReason(action)&&reason.trim().length<3){say(tt('admin.app.write-a-clear-reason-first-it-is-audited'),true);return}
  if(action==='pay'&&reference.trim().length<3){say(tt('admin.app.write-the-payout-reference-first'),true);return}
  if(action==='approve'&&!window.confirm(tt('admin.app.approve-settlement-for-with-net-approval-does-not', { v0: String(dataText(s.sellerNameAr, s.sellerNameEn)), v1: String(yer(s.netYer)) })))return;
  if(action==='pay'&&!window.confirm(tt('admin.app.record-payout-of-with-reference-make-sure-the', { v0: String(yer(s.netYer)), v1: String(reference.trim()) })))return;
  setBusy(action);
  try{
   const body:Record<string,unknown>={};
   if(action==='approve'&&note.trim())body.note=note.trim();
   if(settlementActionNeedsReason(action))body.reason=reason.trim();
   if(action==='pay'){body.payoutReference=reference.trim();body.amountYer=s.netYer;body.currency='YER'}
   const r=await api<{data:SellerSettlement}>(`admin/seller-settlements/${s.id}/${action}`,{method:'POST',headers:{'idempotency-key':`admin-settlement-${action}-${s.id}-${Date.now()}-${Math.random().toString(36).slice(2,10)}`},body:JSON.stringify(body)});
   setSettlement(r.data);setReason('');setNote('');setReference('');
   say(`${SETTLEMENT_ACTION_LABEL[action]}: ${SETTLEMENT_STATUS_LABEL[r.data.status]}`);
   await reload();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.the-action-failed'),true)}finally{setBusy('')}
 }
 const modalRef=useModalA11y(close);
 return<div className="modalWrap" onClick={close}><div className="modal" ref={modalRef} role="dialog" aria-modal="true" aria-label={tt('admin.app.settlement', { v0: String(dataText(s.sellerNameAr, s.sellerNameEn)) })} tabIndex={-1} onClick={e=>e.stopPropagation()}>
  <div className="panelHead"><h3>{tt('admin.app.settlement-2')}{dataText(s.sellerNameAr, s.sellerNameEn)}</h3><button className="btn ghost small" onClick={close}>{tt('admin.app.close')}</button></div>
  <div className="kv">
   <div><small>{tt('admin.app.status')}</small><b>{SETTLEMENT_STATUS_LABEL[s.status]}</b></div>
   <div><small>{tt('admin.app.gross-commission-net')}</small><b>{yer(s.grossYer)} / {yer(s.commissionYer)} / {yer(s.netYer)}</b></div>
   <div><small>{tt('admin.app.prepared-by')}</small>{s.createdByUserId}</div>
   <div><small>{tt('admin.app.approved-by')}</small>{s.approvedByUserId??'—'}{s.approvedAt?` · ${dateTime(s.approvedAt)}`:''}</div>
   <div><small>{tt('admin.app.paid-by')}</small>{s.paidByUserId??'—'}{s.paidAt?` · ${dateTime(s.paidAt)}`:''}</div>
   <div><small>{tt('admin.app.payout-reference')}</small>{s.payoutReference??'—'}</div>
   {s.rejectionReason&&<div><small>{tt('admin.app.rejection-reason')}</small>{s.rejectionReason}</div>}
   {s.cancelReason&&<div><small>{tt('admin.app.cancellation-reason')}</small>{s.cancelReason}</div>}
   {s.reversalReason&&<div><small>{tt('admin.app.reversal-reason')}</small>{s.reversalReason}</div>}
  </div>
  <div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')} style={{marginTop:14}}><table><thead><tr><th scope="col">{tt('admin.app.order')}</th><th scope="col">{tt('admin.app.method')}</th><th scope="col">{tt('admin.app.payable-gross')}</th><th scope="col">{tt('admin.app.commission')}</th><th scope="col">{tt('admin.app.payable-net')}</th><th scope="col">{tt('admin.app.item-share')}</th><th scope="col">{tt('admin.app.item-status')}</th></tr></thead><tbody>
   {s.items.map(i=><tr key={i.id}><td><b>{i.orderNumber}</b></td><td>{PAYMENT_METHOD_LABEL[i.paymentMethod]}</td><td>{yer(i.grossYer)}</td><td>{yer(i.commissionShareYer)}</td><td>{yer(i.netYer)}</td><td><b>{yer(i.amountYer)}</b></td><td>{i.status==='included'?tt('admin.app.active'):i.status==='released'?tt('admin.app.released'):tt('admin.app.reversed')}</td></tr>)}
  </tbody></table></div>
  <div style={{display:'grid',gap:10,marginTop:14}}>
   <input placeholder={tt('admin.app.optional-approval-note')} value={note} onChange={e=>setNote(e.target.value)}/>
   <input placeholder={tt('admin.app.rejection-payout-cancellation-reversal-reason-required-for-those')} value={reason} onChange={e=>setReason(e.target.value)}/>
   <input placeholder={tt('admin.app.documented-external-payout-reference-when-recording-payout')} value={reference} onChange={e=>setReference(e.target.value)}/>
  </div>
  <div className="actions" style={{marginTop:14}}>
   {allowedSettlementActions(s.status).map(action=><button key={action} className={`btn small${action==='reject'||action==='cancel'||action==='reverse'?' ghost':''}`} disabled={!!busy} onClick={()=>void act(action)}>{SETTLEMENT_ACTION_LABEL[action]}</button>)}
  </div>
  {s.auditLog.length>0&&<><h4>{tt('admin.app.audit-log')}</h4><div className="kv">{s.auditLog.map(a=><div key={a.id}><small>{dateTime(a.at)} · {a.actorRole}</small>{a.action}{a.fromStatus?` · ${a.fromStatus} ← ${a.toStatus??''}`:''}{a.reason?` · ${a.reason}`:''}</div>)}</div></>}
 </div></div>;
}

function CommissionRulesPanel({rules,reload,say,canWrite}:{rules:CommissionRule[]|null;reload:()=>Promise<void>;say:(t:string,e?:boolean)=>void;canWrite:boolean}){
  useLanguage(); // اشتراك لغة: إعادة رسم عند التبديل (الدفعة 50)
 const[percent,setPercent]=useState('0');const[fixed,setFixed]=useState('0');const[reason,setReason]=useState('');const[busy,setBusy]=useState(false);
 async function create(){
  const pct=Number(percent);const fx=Number(fixed);
  if(!Number.isFinite(pct)||pct<0||pct>100||!Number.isInteger(fx)||fx<0){say(tt('admin.app.invalid-commission'),true);return}
  if(reason.trim().length<3){say(tt('admin.app.write-the-commission-decision-reason-it-is-audited'),true);return}
  if(!window.confirm(tt('admin.app.record-a-general-commission-of-from-now-previous', { v0: String(pct), v1: String(fx?` + ${yer(fx)}`:'') })))return;
  setBusy(true);
  try{
   await api('admin/commission-rules',{method:'POST',body:JSON.stringify({percentBps:Math.round(pct*100),fixedYer:fx,reason:reason.trim()})});
   say(tt('admin.app.new-commission-rule-recorded'));setReason('');await reload();
  }catch(e){say(e instanceof Error?e.message:tt('admin.app.could-not-record-the-commission'),true)}finally{setBusy(false)}
 }
 return<div className="panel">
  <div className="panelHead"><h3>{tt('admin.app.platform-commission-rules')}</h3><span className="muted small">{tt('admin.app.the-default-is-0-until-the-owner-sets')}</span></div>
  {rules===null?<div className="loading" role="status" aria-live="polite" aria-busy="true"><div className="skel"/><p>{tt('admin.app.loading-commission-rules')}</p></div>
  :rules.length===0?<Empty text={tt('admin.app.no-commission-rules')}/>
  :<div className="tableWrap" tabIndex={0} role="region" aria-label={tt('admin.app.keyboard-horizontally-scrollable-table')}><table><thead><tr><th scope="col">{tt('admin.app.scope')}</th><th scope="col">{tt('admin.app.percent')}</th><th scope="col">{tt('admin.app.fixed')}</th><th scope="col">{tt('admin.app.effective-from')}</th><th scope="col">{tt('admin.app.to')}</th><th scope="col">{tt('admin.app.decision-note')}</th></tr></thead><tbody>
    {rules.map(r=><tr key={r.id}><td>{r.sellerId??tt('admin.app.general')}</td><td><b>{r.percent}%</b></td><td>{yer(r.fixedYer)}</td><td className="small">{dateTime(r.effectiveFrom)}</td><td className="small">{r.effectiveUntil?dateTime(r.effectiveUntil):tt('admin.app.open')}</td><td className="small">{r.assumptionNote??'—'}</td></tr>)}
   </tbody></table></div>}
  {canWrite?<form className="filters" style={{marginTop:14}} onSubmit={e=>{e.preventDefault();void create()}}>
   <input inputMode="decimal" aria-label={tt('admin.app.commission-percent')} placeholder={tt('admin.app.percent-2')} value={percent} onChange={e=>setPercent(e.target.value)}/>
   <input inputMode="numeric" aria-label={tt('admin.app.fixed-commission-in-riyals')} placeholder={tt('admin.app.fixed-yer')} value={fixed} onChange={e=>setFixed(e.target.value)}/>
   <input aria-label={tt('admin.app.commission-decision-reason')} placeholder={tt('admin.app.commission-decision-reason-required')} value={reason} onChange={e=>setReason(e.target.value)}/>
   <button className="btn" disabled={busy}>{tt('admin.app.record-new-rule')}</button>
  </form>:<p className="muted small">{tt('admin.app.recording-a-new-commission-rule-is-an-owner')}</p>}
 </div>;
}
