'use client';
import { tt, dataText, dataListText, getCurrentLanguage } from '@/lib/i18n';
import{useCallback,useEffect,useMemo,useRef,useState}from'react';
import dynamic from 'next/dynamic';
/* الدفعة 31: أقسام ثانوية تُحمَّل عند الحاجة لا مع الصفحة الأولى */
const SectionLoading=()=>{const{t}=useLanguage();return<div className="state" role="status" aria-live="polite" aria-busy="true">{t('common.loadingSection')}</div>};
const AccountSecurity=dynamic(()=>import('./account-security'),{loading:SectionLoading});
const AfterSalesView=dynamic(()=>import('./after-sales'),{loading:SectionLoading});
const SupportView=dynamic(()=>import('./support'),{loading:SectionLoading});
const NotificationCenter=dynamic(()=>import('./notification-center'),{loading:SectionLoading});
const LoyaltyView=dynamic(()=>import('./loyalty'),{loading:SectionLoading});
const WalletView=dynamic(()=>import('./wallet'),{loading:SectionLoading});
const InvoicesView=dynamic(()=>import('./invoices'),{loading:SectionLoading});
const ReferralsView=dynamic(()=>import('./referrals'),{loading:SectionLoading});
const MyQuestionsView=dynamic(()=>import('./my-questions'),{loading:SectionLoading});
const SavedListsView=dynamic(()=>import('./saved-lists'),{loading:SectionLoading});
const StoreFollowsView=dynamic(()=>import('./store-follows'),{loading:SectionLoading});
const SavedSearchesView=dynamic(()=>import('./saved-searches'),{loading:SectionLoading});
const RecentlyViewedView=dynamic(()=>import('./recently-viewed'),{loading:SectionLoading});
import{ConsentPanel,ContentBanners,ContentFaqs,ContentFooterLinks}from'./content';
import{useLanguage}from'./language-client';
import{wipePwaLocalData}from'@/lib/pwa';
import{CATALOG_SNAPSHOT_KEY,OFFLINE_CONFLICTS_KEY,OFFLINE_OWNER_KEY,OFFLINE_QUEUE_KEY,enqueueAction,newOfflineKey,parseCatalogSnapshot,parseQueue,queueBelongsToOwner,staleSnapshotLabel,toCatalogSnapshot,type OfflineAction,type OfflineConflict}from'@/lib/offline';
import{apiErrorMessage,availableCouponLabel,closureNoticeText,buildCheckoutBody,buildProductsQuery,buildSellerApplicationBody,canApplyAsSeller,canCancelOrder,canChooseManualTransfer,reorderStatusLabel,reorderReasonLabel,loyaltyRedeemHint,walletSpendHint,dateTime,isValidSellerSlug,isValidYemeniPhone,minPriceYer,ORDER_LABEL,PAYMENT_METHOD_LABEL,PAYMENT_STATUS_LABEL,paymentStatusHint,productImageSrc,purchasableVariants,receiptSrc,RECEIPT_STATUS_LABEL,SELLER_APPLICATION_LABEL,SHIPMENT_LABEL,stockLabel,totalStock,trackingStepIndex,TRACKING_STEPS,validateReceiptFile,whatsAppShareUrl,yer,productPath,storePath,variantPrice,toggleCompareIds,compareAttributeKeys,sortOptions,imageSrc,type Address,type CartSummary,type Category,type CouponStatus,type AvailableCoupon,type District,type Governorate,type Neighborhood,type NotificationItem,type Order,type OrderPayment,type ReorderResult,type PaymentMethod,type Product,type Seller,type SellerApplication,type SellerApplicationForm,type SellerApplicationStatus,type Tracking,type TransferAccount,type User,type Suggestion,type SavedItem,type SearchMeta,categoryPath,categoryChipLabel}from'@/lib/logic';

type View='home'|'cart'|'checkout'|'orders'|'afterSales'|'support'|'addresses'|'notifications'|'login'|'success'|'seller'|'favorites'|'savedLists'|'storeFollows'|'savedSearches'|'recentlyViewed'|'compare'|'security'|'loyalty'|'wallet'|'invoices'|'referrals'|'questions';
interface PageMeta{total:number;page:number;pageSize:number;totalPages:number;search?:SearchMeta;facets?:{categories:{id:string;count:number}[];districts?:{id:string;count:number}[]}}
async function api<T>(path:string,init:RequestInit={}):Promise<T>{
  const r=await fetch(`/api/${path}`,{...init,headers:{'content-type':'application/json',...(init.headers??{})}});
  const b=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(apiErrorMessage(b));
  return b as T;
}
const origin=()=>typeof window!=='undefined'?window.location.origin:'';

export default function StoreApp(){
  const{t}=useLanguage(); // الدفعة 43: تنقل رئيسي وعناصر أساسية مترجمة
  const[view,setView]=useState<View>('home');
  const[user,setUser]=useState<User|null>(null);
  const[categories,setCategories]=useState<Category[]>([]);
  const[sellers,setSellers]=useState<Seller[]>([]);
  const[products,setProducts]=useState<Product[]>([]);
  const[meta,setMeta]=useState<PageMeta>({total:0,page:1,pageSize:12,totalPages:1});
  const[loading,setLoading]=useState(true);
  const[error,setError]=useState('');
  const[toast,setToast]=useState<{msg:string;err?:boolean}|null>(null);
  const[q,setQ]=useState('');const[categoryId,setCategoryId]=useState('');const[sellerId,setSellerId]=useState('');
  const[minPrice,setMinPrice]=useState('');const[maxPrice,setMaxPrice]=useState('');const[inStock,setInStock]=useState(false);
  const[sort,setSort]=useState('');const[page,setPage]=useState(1);
  const[governorateCode,setGovernorateCode]=useState('');const[districtCode,setDistrictCode]=useState('');const[neighborhoodId,setNeighborhoodId]=useState('');const[neighborhoods,setNeighborhoods]=useState<Neighborhood[]>([]);
  const[minRating,setMinRating]=useState('');const[dataScope,setDataScope]=useState('all');const[governorates,setGovernorates]=useState<Governorate[]>([]);
  const[districts,setDistricts]=useState<District[]>([]);const[suggestions,setSuggestions]=useState<Suggestion[]>([]);
  const[showSuggest,setShowSuggest]=useState(false);
  const[favorites,setFavorites]=useState<SavedItem[]>([]);const[compareItems,setCompareItems]=useState<SavedItem[]>([]);
  const[favoriteIds,setFavoriteIds]=useState<Set<string>>(new Set());const[compareIds,setCompareIds]=useState<string[]>([]);
  const[cart,setCart]=useState<CartSummary|null>(null);
  const[addresses,setAddresses]=useState<Address[]>([]);
  const[orders,setOrders]=useState<Order[]>([]);
  const[unreadCount,setUnreadCount]=useState(0);
  const[couponStatus,setCouponStatus]=useState<CouponStatus|null>(null);
  const[lastOrder,setLastOrder]=useState<Order|null>(null);
  const toastTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const showToast=useCallback((msg:string,err=false)=>{setToast({msg,err});if(toastTimer.current)clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToast(null),4200)},[]);
  const sellerName=useCallback((id:string)=>{const s=sellers.find(x=>x.id===id);return s?dataText(s.nameAr,s.nameEn):tt('store.product.local-seller')},[sellers]);
  const unread=unreadCount;

  const loadProducts=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const query=buildProductsQuery({q,categoryId,sellerId,governorateCode,districtCode,neighborhoodId,minRating,minPriceYer:minPrice,maxPriceYer:maxPrice,inStockOnly:inStock,dataScope,sort,page,pageSize:12});
      const r=await api<{data:Product[];meta:PageMeta}>(`catalog/products?${query}`);
      setProducts(r.data);setMeta(r.meta);setStaleSnapshotAt('');
      try{localStorage.setItem(CATALOG_SNAPSHOT_KEY,JSON.stringify(toCatalogSnapshot(r.data)))}catch{/* لقطة عامة اختيارية */}
    }catch(e){
      // دون اتصال: آخر كتالوج عام محفوظ موسوماً بتوقيته وتحذيره،
      // بلا أي بيانات حساب أو طلب، والسعر والمخزون يُحسمان خادمياً.
      const snapshot=(()=>{try{return parseCatalogSnapshot(localStorage.getItem(CATALOG_SNAPSHOT_KEY))}catch{return null}})();
      if(snapshot&&snapshot.items.length>0){
        setProducts(snapshot.items.map(i=>({...i,nameEn:i.nameEn??'',descriptionAr:'',descriptionEn:'',sku:'',tags:[],images:[],variants:i.variants.map(v=>({...v,nameEn:v.nameEn??'',sku:'',attributes:{}}))})));
        setMeta({total:snapshot.items.length,page:1,pageSize:snapshot.items.length,totalPages:1});
        setStaleSnapshotAt(snapshot.savedAt);setError('');
      }else setError(e instanceof Error?e.message:tt('store.app.could-not-load-products'));
    }finally{setLoading(false)}
  },[q,categoryId,sellerId,governorateCode,districtCode,neighborhoodId,minRating,minPrice,maxPrice,inStock,dataScope,sort,page]);

  const loadCart=useCallback(async()=>{try{const r=await api<{data:CartSummary}>('cart');setCart(r.data)}catch{setCart(null)}},[]);
  const loadAddresses=useCallback(async()=>{try{const r=await api<{data:Address[]}>('customer/addresses');setAddresses(r.data)}catch{setAddresses([])}},[]);
  const loadOrders=useCallback(async()=>{try{const r=await api<{data:Order[]}>('orders');setOrders(r.data)}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-load-orders'),true)}},[showToast]);
  const loadNotifications=useCallback(async()=>{try{const r=await api<{data:{unreadCount:number}}>('notifications/unread-count');setUnreadCount(r.data.unreadCount)}catch{setUnreadCount(0)}},[]);
  const loadFavorites=useCallback(async()=>{try{const r=await api<{data:{items:SavedItem[]}}>('customer/favorites');setFavorites(r.data.items);setFavoriteIds(new Set(r.data.items.map(i=>i.productId)))}catch{setFavorites([]);setFavoriteIds(new Set())}},[]);
  const loadCompare=useCallback(async()=>{try{const r=await api<{data:{items:SavedItem[]}}>('customer/compare');setCompareItems(r.data.items);setCompareIds(r.data.items.map(i=>i.productId))}catch{setCompareItems([]);setCompareIds([])}},[]);
  const loadCoupon=useCallback(async()=>{try{const r=await api<{data:CouponStatus}>('coupons/first-order');setCouponStatus(r.data)}catch{setCouponStatus(null)}},[]);

  useEffect(()=>{void loadProducts()},[loadProducts]);
  useEffect(()=>{(async()=>{
    try{const[c,s,g]=await Promise.all([api<{data:Category[]}>('catalog/categories'),api<{data:Seller[]}>('catalog/sellers'),api<{data:Governorate[]}>('regions/governorates')]);setCategories(c.data);setSellers(s.data);setGovernorates(g.data)}catch{/* تظهر رسالة المنتجات */}
    try{const me=await api<{data:User}>('auth/me');setUser(me.data)}catch{setUser(null)}
  })()},[]);
  useEffect(()=>{if(user){void loadCart();void loadAddresses();void loadNotifications();void loadCoupon();void loadOrders();void loadFavorites();void loadCompare()}},[user,loadCart,loadAddresses,loadNotifications,loadCoupon,loadOrders,loadFavorites,loadCompare]);
  useEffect(()=>{if(!governorateCode){setDistricts([]);return}let live=true;api<{data:District[]}>(`regions/governorates/${encodeURIComponent(governorateCode)}/districts`).then(r=>{if(live)setDistricts(r.data)}).catch(()=>{if(live)setDistricts([])});return()=>{live=false}},[governorateCode]);
  useEffect(()=>{if(!governorateCode||!districtCode){setNeighborhoods([]);return}let live=true;api<{data:Neighborhood[]}>(`regions/governorates/${encodeURIComponent(governorateCode)}/districts/${encodeURIComponent(districtCode)}/neighborhoods`).then(r=>{if(live)setNeighborhoods(r.data)}).catch(()=>{if(live)setNeighborhoods([])});return()=>{live=false}},[governorateCode,districtCode]);
  useEffect(()=>{const term=q.trim();if(term.length<2){setSuggestions([]);return}const t=setTimeout(()=>{api<{data:Suggestion[]}>(`catalog/suggest?q=${encodeURIComponent(term)}`).then(r=>setSuggestions(r.data)).catch(()=>setSuggestions([]))},250);return()=>clearTimeout(t)},[q]);

  const[offlineQueue,setOfflineQueue]=useState<OfflineAction[]>([]);
  const[offlineConflicts,setOfflineConflicts]=useState<OfflineConflict[]>([]);
  const[staleSnapshotAt,setStaleSnapshotAt]=useState('');
  const[syncing,setSyncing]=useState(false);
  const[pendingView,setPendingView]=useState<View|null>(null);
  const persistQueue=useCallback((queue:OfflineAction[])=>{setOfflineQueue(queue);try{localStorage.setItem(OFFLINE_QUEUE_KEY,JSON.stringify(queue))}catch{/* أفضل جهد */}},[]);
  const persistConflicts=useCallback((conflicts:OfflineConflict[])=>{setOfflineConflicts(conflicts);try{localStorage.setItem(OFFLINE_CONFLICTS_KEY,JSON.stringify(conflicts))}catch{/* أفضل جهد */}},[]);
  const queueOffline=useCallback((action:Omit<OfflineAction,'key'|'queuedAt'>)=>{
    if(!user)return false;
    try{localStorage.setItem(OFFLINE_OWNER_KEY,user.id)}catch{/* أفضل جهد */}
    persistQueue(enqueueAction(offlineQueue,{...action,key:newOfflineKey(),queuedAt:new Date().toISOString()}));
    return true;
  },[user,offlineQueue,persistQueue]);
  const syncOfflineQueue=useCallback(async()=>{
    if(!user||syncing||offlineQueue.length===0||!navigator.onLine)return;
    let owner:string|null=null;try{owner=localStorage.getItem(OFFLINE_OWNER_KEY)}catch{owner=null}
    if(!queueBelongsToOwner(owner,user.id)){
      // إجراءات مستخدم سابق لا تُزامَن تحت حساب جديد أبداً.
      persistQueue([]);persistConflicts([]);
      showToast(tt('store.app.local-actions-from-a-previous-user'),true);
      return;
    }
    setSyncing(true);
    try{
      const r=await api<{data:{results:{key:string;status:string;code?:string;messageAr:string;currentUnitPriceYer?:number;availableStock?:number}[]}}>('customer/sync/actions',{method:'POST',body:JSON.stringify({actions:offlineQueue.map(({productNameAr:_n,productNameEn:_e,queuedAt:_q,...a})=>a)})});
      const remaining:OfflineAction[]=[];const conflicts=[...offlineConflicts];let applied=0;
      for(const result of r.data.results){
        const action=offlineQueue.find(a=>a.key===result.key);if(!action)continue;
        if(result.status==='applied'||result.status==='duplicate')applied+=1;
        else if(result.status==='conflict')conflicts.push({...action,code:result.code,messageAr:result.messageAr,currentUnitPriceYer:result.currentUnitPriceYer,availableStock:result.availableStock});
        else showToast(result.messageAr,true);
      }
      persistQueue(remaining);persistConflicts(conflicts);
      if(applied>0)showToast(tt('store.app.synced-of-your-local-actions-successfully',{v0:String(applied)}));
      if(conflicts.length>offlineConflicts.length)showToast(tt('store.app.some-actions-conflicted-with-the-current'),true);
      void loadCart();void loadFavorites();
    }catch{/* تبقى القائمة كما هي للمحاولة التالية بلا تكرار بفضل المفاتيح */}
    finally{setSyncing(false)}
  },[user,syncing,offlineQueue,offlineConflicts,persistQueue,persistConflicts,showToast,loadCart,loadFavorites]);
  useEffect(()=>{try{setOfflineQueue(parseQueue(localStorage.getItem(OFFLINE_QUEUE_KEY)));const c=JSON.parse(localStorage.getItem(OFFLINE_CONFLICTS_KEY)??'[]');if(Array.isArray(c))setOfflineConflicts(c)}catch{/* قائمة محلية اختيارية */}},[]);
  useEffect(()=>{const onOnline=()=>{void syncOfflineQueue();void loadProducts()};window.addEventListener('online',onOnline);return()=>window.removeEventListener('online',onOnline)},[syncOfflineQueue,loadProducts]);
  useEffect(()=>{if(user)void syncOfflineQueue()},[user]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{const viewParam=new URLSearchParams(window.location.search).get('view');if(viewParam&&['home','cart','orders','favorites','savedLists','storeFollows','savedSearches','recentlyViewed','compare','notifications','addresses'].includes(viewParam))setPendingView(viewParam as View)},[]);
  useEffect(()=>{if(user&&pendingView){setView(pendingView);setPendingView(null)}},[user,pendingView]);
  const requireLogin=(next:View)=>{if(user){setView(next)}else{setPendingView(next);showToast(tt('store.app.sign-in-with-your-phone-number'));setView('login')}};
  const addToCart=async(p:Product,variantId?:string,quantity=1)=>{
    if(!user){showToast(tt('store.app.sign-in-to-add-the-product'));setView('login');return}
    const variant=p.variants.find(x=>x.id===variantId)??purchasableVariants(p)[0];
    const v=variant?.id;
    if(!v||!variant){showToast(tt('store.app.this-product-is-currently-unavailable'),true);return}
    const expectedUnitPriceYer=variantPrice(p,variant);
    if(!navigator.onLine){
      if(queueOffline({type:'cart.add',productId:p.id,variantId:v,quantity,expectedUnitPriceYer,productNameAr:p.nameAr,productNameEn:p.nameEn}))
        showToast(tt('store.app.was-saved-locally-and-will-sync',{v0:String(dataText(p.nameAr, p.nameEn))}));
      return;
    }
    try{const r=await api<{data:CartSummary}>('cart/items',{method:'POST',body:JSON.stringify({productId:p.id,variantId:v,quantity})});setCart(r.data);showToast(tt('store.app.was-added-to-the-cart',{v0:String(dataText(p.nameAr, p.nameEn))}))}
    catch(e){
      const message=e instanceof Error?e.message:'';
      if(!navigator.onLine||message.includes(tt('store.app.could-not-reach-the-store-server'))){
        if(queueOffline({type:'cart.add',productId:p.id,variantId:v,quantity,expectedUnitPriceYer,productNameAr:p.nameAr,productNameEn:p.nameEn}))
          showToast(tt('store.app.was-saved-locally-and-will-sync-2',{v0:String(dataText(p.nameAr, p.nameEn))}));
      }else showToast(message||tt('store.product.could-not-add-it'),true);
    }
  };
  const share=async(p:Product)=>{
    const url=`${origin()}/products/${encodeURIComponent(p.id)}`;
    try{await navigator.clipboard.writeText(url);showToast(tt('store.app.product-link-copied-share-it-with'))}
    catch{showToast(url)}
  };
  const toggleFavorite=async(p:Product)=>{
    if(!user){showToast(tt('store.app.sign-in-to-save-favorites'));setView('login');return}
    if(!navigator.onLine){
      const removing=favoriteIds.has(p.id);
      if(queueOffline({type:removing?'favorite.remove':'favorite.add',productId:p.id,productNameAr:p.nameAr,productNameEn:p.nameEn})){
        setFavoriteIds(prev=>{const next=new Set(prev);if(removing)next.delete(p.id);else next.add(p.id);return next});
        showToast(tt('store.app.the-favorite-action-was-saved-locally'));
      }
      return;
    }
    try{
      if(favoriteIds.has(p.id)){await api(`customer/favorites/${encodeURIComponent(p.id)}`,{method:'DELETE'});showToast(tt('store.app.removed-from-favorites'))}
      else{await api('customer/favorites',{method:'POST',body:JSON.stringify({productId:p.id})});showToast(tt('store.app.saved-to-favorites-we-will-notify'))}
      void loadFavorites();
    }catch(e){
      const message=e instanceof Error?e.message:'';
      if(!navigator.onLine||message.includes(tt('store.app.could-not-reach-the-store-server'))){
        const removing=favoriteIds.has(p.id);
        if(queueOffline({type:removing?'favorite.remove':'favorite.add',productId:p.id,productNameAr:p.nameAr,productNameEn:p.nameEn}))
          showToast(tt('store.app.the-favorite-action-was-saved-locally'));
      }else showToast(message||tt('store.app.could-not-update-favorites'),true);
    }};
  const toggleCompare=async(p:Product)=>{
    if(!user){showToast(tt('store.app.sign-in-to-save-comparison'));setView('login');return}
    const next=toggleCompareIds(compareIds,p.id);
    if(next.error){showToast(next.error,true);return}
    try{
      if(compareIds.includes(p.id)){await api(`customer/compare/${encodeURIComponent(p.id)}`,{method:'DELETE'});showToast(tt('store.app.removed-from-comparison'))}
      else{await api('customer/compare',{method:'POST',body:JSON.stringify({productId:p.id})});showToast(tt('store.app.added-to-comparison'))}
      void loadCompare();
    }catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-update-comparison'),true)}};
  const logout=async()=>{await api('auth/logout',{method:'POST',body:'{}'}).catch(()=>undefined);await wipePwaLocalData();setOfflineQueue([]);setOfflineConflicts([]);setStaleSnapshotAt('');setUser(null);setCart(null);setOrders([]);setUnreadCount(0);setPendingView(null);setFavorites([]);setCompareItems([]);setFavoriteIds(new Set());setCompareIds([]);setView('home');showToast(tt('store.app.you-are-signed-out-see-you'))};

  return(<>
    <header className="topbar"><div className="wrap">
      <div className="topbar-in">
        <a className="brand" href="/" aria-label={`${t('app.store')} — ${t('nav.store.home')}`}><span className="brand-mark" aria-hidden>{tt('store.category.y')}</span><span>{t('app.store')}<small>{t('common.brandTagline')}</small></span></a>
        <form className="search" role="search" onSubmit={e=>{e.preventDefault();setPage(1);setView('home');void loadProducts()}}>
          <span style={{position:'relative',flex:1,display:'flex'}}>
          <input aria-label={t('common.searchLabel')} placeholder={t('common.searchPlaceholder')} value={q} autoComplete="off"
            onFocus={()=>setShowSuggest(true)} onBlur={()=>setTimeout(()=>setShowSuggest(false),180)}
            onChange={e=>{setQ(e.target.value);setPage(1);setShowSuggest(true)}} style={{flex:1}}/>
          {showSuggest&&suggestions.length>0&&<span className="suggest" role="listbox" aria-label={tt('store.app.search-suggestions')}>
            {suggestions.map(sg=><a key={`${sg.type}-${sg.id}`} role="option" aria-selected="false"
              href={sg.type==='product'?`/products/${encodeURIComponent(sg.slug??sg.id)}`:sg.type==='seller'?`/stores/${encodeURIComponent(sg.slug??sg.id)}`:`/categories/${encodeURIComponent(sg.slug??sg.id)}`}
              onClick={e=>{if(sg.type==='category'){e.preventDefault();setCategoryId(sg.id);setQ('');setPage(1);setView('home');setShowSuggest(false)}}}>
              <span>{sg.type==='product'?'🛍️':sg.type==='seller'?'🏪':'🗂️'} {dataText(sg.nameAr, sg.nameEn)}{sg.isDemo?tt('store.content.demo'):''}{sg.closure?.state==='active'?` — ${tt('store.closure.badge')}`:''}{sg.matchedVia==='synonym'?tt('store.app.synonym',{v0:String(sg.matchedTermAr??'')}):sg.matchedVia==='correction'?tt('store.app.correction',{v0:String(sg.matchedTermAr??'')}):''}</span>
              {sg.type==='product'&&sg.minPriceYer!=null&&<b>{yer(sg.minPriceYer)}</b>}
            </a>)}
          </span>}
          </span>
          <button type="submit">{t('common.search')}</button>
        </form>
        <div className="top-actions">
          <button className="pill" onClick={()=>requireLogin('cart')}>{t('common.cart')} {cart&&cart.totalQuantity>0&&<span className="badge">{cart.totalQuantity}</span>}</button>
          <button className="pill" onClick={()=>requireLogin('notifications')}>{t('common.notifications')} {unread>0&&<span className="badge">{unread}</span>}</button>
          {user?<><span className="pill" aria-label={t('common.yourAccount')}>{user.nameAr??user.phone}</span><button className="pill" onClick={()=>void logout()}>{t('common.logoutShort')}</button></>
            :<button className="pill" onClick={()=>setView('login')}>{t('common.loginPhone')}</button>}
        </div>
      </div>
      <nav className="nav" aria-label={t('nav.store.label')}>
        {(['home','cart','orders','questions','afterSales','support','addresses','favorites','savedLists','storeFollows','savedSearches','recentlyViewed','compare','notifications','loyalty','wallet','referrals','invoices','security','seller'] as View[]).map(v=>(
          <button key={v} aria-current={view===v?'page':undefined} onClick={()=>v==='home'?setView('home'):requireLogin(v)}>{v==='savedLists'?tt('store.savedLists.nav'):v==='storeFollows'?tt('store.storeFollows.nav'):v==='savedSearches'?tt('store.savedSearches.nav'):v==='recentlyViewed'?tt('store.recentlyViewed.nav'):t(`nav.store.${v}`)}</button>))}
      </nav>
    </div></header>

    <main id="main" className="wrap">
      {view==='home'&&<>
        <section className="hero">
          <h1>{tt('store.app.authentic-yemeni-products-delivered-to-your')}</h1>
          <p>{tt('store.app.shop-from-local-sellers-and-pay')}</p>
          <div className="perks"><span>{tt('store.app.cash-on-delivery')}</span><span>{tt('store.app.manual-transfer-with-receipt')}</span><span>{tt('store.app.delivery-inside-sanaa')}</span><span>{tt('store.app.track-your-order-moment-by-moment')}</span></div>
          <div className="row" style={{marginTop:18}}><button className="btn btn-gold" onClick={()=>requireLogin('seller')}>{tt('store.app.have-a-store-join-as-a')}</button></div>
        </section>
        <div className="trust-strip" aria-label={tt('store.redesign.deals')}><span>{tt('store.redesign.sanaa')}</span><span>{tt('store.redesign.cod')}</span><span>{tt('store.redesign.whatsapp')}</span><span>{tt('store.redesign.light')}</span></div>
        <ContentBanners placement="home" audience="store"/>
        {couponStatus?.eligible&&<div className="coupon-banner" role="status">🎁 {couponStatus.messageAr}{' '}{tt('store.app.use-code')}{' '}<b dir="ltr">{couponStatus.code}</b>{' '}{tt('store.app.when-completing-your-first-order')}</div>}
        {staleSnapshotAt&&<div className="coupon-banner" role="alert">⚠️ {staleSnapshotLabel(staleSnapshotAt)}</div>}
        <div className="chips" role="group" aria-label={tt('store.app.categories')}>
          <button className="chip" aria-pressed={categoryId===''} onClick={()=>{setCategoryId('');setPage(1)}}>{tt('store.app.all-products')}</button>
          {categories.map(c=><span key={c.id} style={{display:'inline-flex',gap:4,alignItems:'center'}}><button className="chip" aria-pressed={categoryId===c.id} title={dataListText(c.pathAr, c.pathEn)} onClick={()=>{setCategoryId(categoryId===c.id?'':c.id);setPage(1)}}>{categoryChipLabel(c)}</button><a className="chip" href={categoryPath(c)} aria-label={tt('store.app.category-page',{v0:String(dataText(c.nameAr, c.nameEn))})}>↗</a></span>)}
        </div>
        <details className="filters-details"><summary>{tt('store.redesign.filters')}</summary><form className="filters" aria-label={tt('store.app.search-filters')} onSubmit={e=>e.preventDefault()}>
          <label>{tt('store.afterSales.seller')}<select value={sellerId} onChange={e=>{setSellerId(e.target.value);setPage(1)}}><option value="">{tt('store.app.all-sellers')}</option>{sellers.map(s=><option key={s.id} value={s.id}>{dataText(s.nameAr, s.nameEn)} — {dataText(s.cityAr, s.cityEn)}</option>)}</select></label>
          <label>{tt('store.app.price-from-yer')}<input inputMode="numeric" type="number" min="0" value={minPrice} onChange={e=>{setMinPrice(e.target.value);setPage(1)}} placeholder="0"/></label>
          <label>{tt('store.app.price-to-yer')}<input inputMode="numeric" type="number" min="0" value={maxPrice} onChange={e=>{setMaxPrice(e.target.value);setPage(1)}} placeholder={tt('store.app.no-limit')}/></label>
          <label>{tt('store.app.governorate')}<select value={governorateCode} onChange={e=>{setGovernorateCode(e.target.value);setDistrictCode('');setNeighborhoodId('');setPage(1)}}><option value="">{tt('store.app.all-governorates')}</option>{governorates.map(g=><option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}</select></label>
          <label>{tt('store.app.district')}<select value={districtCode} disabled={!governorateCode} onChange={e=>{setDistrictCode(e.target.value);setNeighborhoodId('');setPage(1)}}><option value="">{governorateCode?(districts.length?tt('store.app.all-districts'):tt('store.app.no-districts-available-yet')):tt('store.app.choose-the-governorate-first')}</option>{districts.map(d=><option key={d.code} value={d.code}>{dataText(d.nameAr, d.nameEn)}{d.isSample?tt('store.app.sample'):''}</option>)}</select></label>
          <label>{tt('store.app.neighborhood')}<select value={neighborhoodId} disabled={!districtCode} onChange={e=>{setNeighborhoodId(e.target.value);setPage(1)}}><option value="">{districtCode?(neighborhoods.length?tt('store.app.all-neighborhoods'):tt('store.app.no-reference-neighborhoods-yet')):tt('store.app.choose-the-district-first')}</option>{neighborhoods.map(n=><option key={n.id} value={n.id}>{dataText(n.nameAr, n.nameEn)}{n.isSample?tt('store.app.sample'):''}</option>)}</select></label>
          <label>{tt('store.app.minimum-rating')}<select value={minRating} onChange={e=>{setMinRating(e.target.value);setPage(1)}}><option value="">{tt('store.app.any-rating')}</option><option value="3">{tt('store.app.3-stars-and-above')}</option><option value="4">{tt('store.app.4-stars-and-above')}</option><option value="4.5">{tt('store.app.4-5-and-above')}</option></select></label>
          <label>{tt('store.app.sort')}<select value={sort} onChange={e=>{setSort(e.target.value);setPage(1)}}>{sortOptions().map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label>
          <label>{tt('store.app.availability')}<select value={inStock?'1':''} onChange={e=>{setInStock(e.target.value==='1');setPage(1)}}><option value="">{tt('store.loyalty.all')}</option><option value="1">{tt('store.app.in-stock-only')}</option></select></label>
          <label>{tt('store.app.data')}<select value={dataScope} onChange={e=>{setDataScope(e.target.value);setPage(1)}}><option value="all">{tt('store.app.all-demo-labelled')}</option><option value="real">{tt('store.app.real-only')}</option><option value="demo">{tt('store.app.demo-only')}</option></select></label>
        </form></details>
        {meta.search&&(meta.search.appliedSynonyms.length>0||q.trim())&&<div className="coupon-banner" role="status">
          {meta.search.appliedSynonyms.map(syn=><span key={syn.termAr}>{tt('store.app.we-also-searched-with-the-synonym')}{syn.expansionAr}{tt('store.app.for')}{syn.termAr}». </span>)}
          <span>{tt('store.app.result-ranking')}{' '}{meta.search.ranking.criteriaAr.join(tt('store.notifications.text'))}.</span>
        </div>}
        <div className="deals-head"><h2>{tt('store.redesign.deals')}</h2><span>{tt('store.redesign.near')}</span></div>
        {loading?<div className="grid" aria-label={tt('store.app.loading')}>{[1,2,3,4].map(i=><div key={i} className="skeleton"/>)}</div>
        :error?<div className="state" role="alert"><div className="big">⚠️</div><p>{error}</p><button className="btn" onClick={()=>void loadProducts()}>{tt('store.app.try-again')}</button></div>
        :products.length===0?<div className="state"><div className="big">🧺</div>
          <p>{meta.search?.zeroResult?.messageAr??tt('store.app.no-products-match-your-search-and')}</p>
          {meta.search?.zeroResult?.correctedQuery&&<button className="btn" onClick={()=>{setQ(meta.search?.zeroResult?.correctedQuery??'');setPage(1)}}>{tt('store.app.search-for')}{meta.search.zeroResult.correctedQuery}»</button>}
          {(meta.search?.zeroResult?.suggestions??[]).length>0&&<div className="chips" aria-label={tt('store.app.alternative-suggestions')}>{meta.search?.zeroResult?.suggestions.map(sg=><a key={`${sg.type}-${sg.id}`} className="chip" href={sg.type==='product'?`/products/${encodeURIComponent(sg.slug??sg.id)}`:sg.type==='category'?`/categories/${encodeURIComponent(sg.slug??sg.id)}`:`/stores/${encodeURIComponent(sg.slug??sg.id)}`}>{dataText(sg.nameAr, sg.nameEn)}{sg.isDemo?tt('store.content.demo'):''}</a>)}</div>}
          {(meta.search?.zeroResult?.categories??[]).length>0&&<div className="chips" aria-label={tt('store.app.browse-categories')}>{meta.search?.zeroResult?.categories.map(c=><button key={c.id} className="chip" onClick={()=>{setCategoryId(c.id);setQ('');setPage(1)}}>{categoryChipLabel(c)}</button>)}</div>}
          <button className="btn btn-ghost" onClick={()=>{setQ('');setCategoryId('');setSellerId('');setGovernorateCode('');setDistrictCode('');setNeighborhoodId('');setMinRating('');setMinPrice('');setMaxPrice('');setInStock(false);setDataScope('all');setSort('');setPage(1)}}>{tt('store.app.clear-all-filters')}</button></div>
        :<><div className="grid">{products.map(p=>{const price=minPriceYer(p);const stock=totalStock(p);return(
          <article className="card" key={p.id}>
            <a href={productPath(p)} aria-label={dataText(p.nameAr, p.nameEn)}><div className="thumb" aria-hidden="true">{p.images[0]&&productImageSrc(p.images[0],'thumb')?<img src={productImageSrc(p.images[0],'thumb')} alt="" width={480} height={360} loading="lazy" decoding="async" style={{width:'100%',height:'100%',objectFit:'cover',borderRadius:14}}/>:'🛍️'}</div></a>
            {p.isDemo&&<span className="demo">{tt('store.category.demo-product')}</span>}
            <h3><a href={productPath(p)}>{dataText(p.nameAr, p.nameEn)}</a></h3>
            <span className="seller">{(()=>{const sl=sellers.find(x=>x.id===p.sellerId);return sl?<a href={storePath(sl)}>{dataText(sl.nameAr, sl.nameEn)} — {dataText(sl.cityAr, sl.cityEn)}</a>:sellerName(p.sellerId)})()}</span>
            <span className="price">{price!==null?yer(price):tt('store.category.unavailable')}</span>
            {(p.sellerClosure??sellers.find(x=>x.id===p.sellerId)?.closure)&&<span className="stock-low" role="status">⏸️ {closureNoticeText(p.sellerClosure??sellers.find(x=>x.id===p.sellerId)?.closure)}</span>}
            <span className={stock===0?'stock-out':stock<=5?'stock-low':'stock-ok'}>{stockLabel(p)}</span>
            <span className="seller">{(p.ratingCount??0)>0?tt('store.app.verified-reviews',{v0:String(p.ratingAverage?.toFixed(1)),v1:String(p.ratingCount)}):tt('store.app.no-reviews-yet')}</span>
            <div className="card-actions">
              <button className="btn btn-sm" disabled={price===null} onClick={()=>void addToCart(p)}>{tt('store.product.add-to-cart')}</button>
              <a className="btn btn-ghost btn-sm" href={whatsAppShareUrl(p,origin())} target="_blank" rel="noreferrer">{tt('store.app.whatsapp')}</a>
              <button className="btn btn-ghost btn-sm" onClick={()=>void share(p)}>{tt('store.product.copy-link')}</button>
              <button className="btn btn-ghost btn-sm" aria-pressed={favoriteIds.has(p.id)} onClick={()=>void toggleFavorite(p)}>{favoriteIds.has(p.id)?tt('store.app.in-favorites'):tt('store.app.favorite')}</button>
              <button className="btn btn-ghost btn-sm" aria-pressed={compareIds.includes(p.id)} onClick={()=>void toggleCompare(p)}>{compareIds.includes(p.id)?tt('store.app.in-comparison'):tt('store.app.compare')}</button>
            </div>
          </article>)})}</div>
          <div className="pager">
            <button className="btn btn-ghost btn-sm" disabled={page<=1} onClick={()=>setPage(page-1)}>{tt('store.notifications.previous')}</button>
            <span>{tt('store.notifications.page')}{' '}{meta.page}{' '}{tt('store.notifications.from')}{' '}{meta.totalPages} · {meta.total}{' '}{tt('store.app.product')}</span>
            <button className="btn btn-ghost btn-sm" disabled={page>=meta.totalPages} onClick={()=>setPage(page+1)}>{tt('store.notifications.next')}</button>
          </div></>}
      </>}

      {view==='home'&&<ContentFaqs audience="store"/>}
      {view==='favorites'&&user&&<section className="panel"><h2>{tt('store.app.my-favorites')}</h2>
        <p className="seller">{tt('store.app.saved-in-your-account-we-notify')}</p>
        {favorites.length>0&&<><p className="seller">{tt('store.app.favoritesAddAllToCartNote')}</p><p className="seller">{tt('store.app.favoritesCopyAllToCompareNote')}</p><div className="card-actions"><button className="btn btn-sm" onClick={async()=>{try{await api('customer/favorites/add-to-cart',{method:'POST',body:JSON.stringify({idempotencyKey:`favcart-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.favoritesAddedToCart'));void loadCart();void loadFavorites()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.favoritesAddAllToCart'),true)}}}>{tt('store.app.favoritesAddAllToCart')}</button><button className="btn btn-ghost btn-sm" onClick={async()=>{try{await api('customer/favorites/copy-to-compare',{method:'POST',body:JSON.stringify({idempotencyKey:`favcompare-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.favoritesCopiedToCompare'));void loadCompare()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.favoritesCopyAllToCompare'),true)}}}>{tt('store.app.favoritesCopyAllToCompare')}</button><button className="btn btn-ghost btn-sm" onClick={async()=>{if(!window.confirm(tt('store.app.clearFavoritesConfirm')))return;await api('customer/favorites',{method:'DELETE'}).catch(()=>undefined);showToast(tt('store.app.favoritesCleared'));void loadFavorites()}}>{tt('store.app.clearFavorites')}</button></div></>}
        {favorites.length===0?<div className="state"><div className="big">🤍</div><p>{tt('store.app.no-products-in-your-favorites-yet')}</p><button className="btn" onClick={()=>setView('home')}>{tt('store.app.browse-products')}</button></div>
        :<div className="grid">{favorites.map(item=><article className="card" key={item.productId}>
          {item.available?<>
            {item.imageUrl&&imageSrc(item.imageUrl)?<div className="thumb"><img src={imageSrc(item.imageUrl)} alt={dataText(item.nameAr, item.nameEn)} width={480} height={360} loading="lazy" decoding="async" style={{width:'100%',height:'100%',objectFit:'cover',borderRadius:14}}/></div>:null}
            {item.isDemo&&<span className="demo">{tt('store.category.demo-product')}</span>}
            <h3><a href={`/products/${encodeURIComponent(item.slug??item.productId)}`}>{dataText(item.nameAr, item.nameEn)}</a></h3>
            {item.seller&&<span className="seller"><a href={`/stores/${encodeURIComponent(item.seller.slug??item.seller.id)}`}>{dataText(item.seller.nameAr, item.seller.nameEn)} — {dataText(item.seller.cityAr, item.seller.cityEn)}</a></span>}{item.seller?.closure&&<span className="stock-low" role="status">⏸️ {closureNoticeText(item.seller.closure)}</span>}
            <span className="price">{item.minPriceYer!=null?yer(item.minPriceYer):tt('store.category.unavailable')}</span>
            {item.priceSnapshotYer!=null&&item.minPriceYer!=null&&item.priceSnapshotYer!==item.minPriceYer&&<span className="seller">{tt('store.app.was')}{' '}{yer(item.priceSnapshotYer)}{' '}{tt('store.app.when-saved')}</span>}
            <span className={item.inStock?'stock-ok':'stock-out'}>{item.inStock?tt('store.app.in-stock',{v0:String(item.totalStock)}):tt('store.app.out-of-stock-we-will-notify')}</span>
          </>:<><h3>{dataText(item.nameAr, item.nameEn)}</h3><span className="stock-out">{tt('store.app.currently-unavailable')}</span></>}
          <div className="card-actions"><button className="btn btn-ghost btn-sm" onClick={async()=>{await api(`customer/favorites/${encodeURIComponent(item.productId)}`,{method:'DELETE'}).catch(()=>undefined);void loadFavorites()}}>{tt('store.app.remove')}</button></div>
        </article>)}</div>}
      </section>}
      {view==='compare'&&user&&<section className="panel"><h2>{tt('store.app.my-comparison')}</h2>
        <p className="seller">{tt('store.app.up-to-4-products-saved-in')}</p>
        {compareItems.length===0?<div className="state"><div className="big">⚖️</div><p>{tt('store.app.no-products-to-compare-yet-tap')}</p><button className="btn" onClick={()=>setView('home')}>{tt('store.app.browse-products')}</button></div>
        :<><div style={{overflowX:'auto'}} tabIndex={0} role="region" aria-label={tt('store.app.comparison-table-horizontally-scrollable-with-the')}><table className="compare-table"><caption className="sr-only">{tt('store.app.selected-products-compared-side-by-side')}</caption><thead><tr><th scope="col">{tt('store.app.comparison-aspect')}</th>{compareItems.map(item=><th scope="col" key={item.productId}>{item.available?<a href={`/products/${encodeURIComponent(item.slug??item.productId)}`}>{dataText(item.nameAr, item.nameEn)}</a>:dataText(item.nameAr, item.nameEn)}{item.isDemo?tt('store.content.demo'):''}</th>)}</tr></thead>
        <tbody>
          <tr><td>{tt('store.app.status')}</td>{compareItems.map(item=><td key={item.productId}>{item.available?(item.inStock?tt('store.app.in-stock-2'):tt('store.app.out-of-stock')):tt('store.app.unavailable')}</td>)}</tr>
          <tr><td>{tt('store.app.lowest-price')}</td>{compareItems.map(item=><td key={item.productId}>{item.available&&item.minPriceYer!=null?yer(item.minPriceYer):'—'}</td>)}</tr>
          <tr><td>{tt('store.app.stock')}</td>{compareItems.map(item=><td key={item.productId}>{item.available?item.totalStock:'—'}</td>)}</tr>
          <tr><td>{tt('store.app.verified-rating')}</td>{compareItems.map(item=><td key={item.productId}>{item.available&&(item.ratingCount??0)>0?`★ ${item.ratingAverage?.toFixed(1)} (${item.ratingCount})`:tt('store.app.no-reviews')}</td>)}</tr>
          <tr><td>{tt('store.afterSales.seller')}</td>{compareItems.map(item=><td key={item.productId}>{item.available&&item.seller?dataText(item.seller.nameAr, item.seller.nameEn):'—'}</td>)}</tr>
          <tr><td>{tt('store.app.variants')}</td>{compareItems.map(item=><td key={item.productId}>{item.available?(item.variants??[]).map(v=>`${dataText(v.nameAr, v.nameEn)}: ${yer(v.unitPriceYer)}`).join(tt('store.notifications.text'))||'—':'—'}</td>)}</tr>
          {compareAttributeKeys(compareItems).map(key=><tr key={key}><td>{key}</td>{compareItems.map(item=><td key={item.productId}>{item.available?([...new Set((item.variants??[]).map(v=>v.attributes[key]).filter(Boolean))].join(tt('store.notifications.text'))||'—'):'—'}</td>)}</tr>)}
          <tr><td></td>{compareItems.map(item=><td key={item.productId}><button className="btn btn-ghost btn-sm" onClick={async()=>{await api(`customer/compare/${encodeURIComponent(item.productId)}`,{method:'DELETE'}).catch(()=>undefined);void loadCompare()}}>{tt('store.app.remove')}</button></td>)}</tr>
        </tbody></table></div>
        <p className="seller">{tt('store.app.compareAddAllToCartNote')}</p><p className="seller">{tt('store.app.compareCopyAllToFavoritesNote')}</p><div className="row" style={{marginTop:12}}><button className="btn btn-sm" onClick={async()=>{try{await api('customer/compare/add-to-cart',{method:'POST',body:JSON.stringify({idempotencyKey:`comparecart-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.compareAddedToCart'));void loadCart();void loadCompare()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.compareAddAllToCart'),true)}}}>{tt('store.app.compareAddAllToCart')}</button><button className="btn btn-ghost btn-sm" onClick={async()=>{try{await api('customer/compare/copy-to-favorites',{method:'POST',body:JSON.stringify({idempotencyKey:`comparefav-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.compareCopiedToFavorites'));void loadFavorites()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.compareCopyAllToFavorites'),true)}}}>{tt('store.app.compareCopyAllToFavorites')}</button><button className="btn btn-ghost btn-sm" onClick={async()=>{await api('customer/compare',{method:'DELETE'}).catch(()=>undefined);void loadCompare()}}>{tt('store.app.clear-the-whole-comparison')}</button></div></>}
      </section>}
      {view==='login'&&<LoginView onDone={u=>{setUser(u);setView(pendingView??'home');setPendingView(null);showToast(tt('store.app.welcome-to-yemen-market'))}} showToast={showToast}/>}
      {view==='cart'&&user&&<CartView cart={cart} addresses={addresses} couponStatus={couponStatus} reload={loadCart} setCart={setCart} goCheckout={()=>setView('checkout')} goHome={()=>setView('home')} goAddresses={()=>setView('addresses')} showToast={showToast}/>}
      {view==='checkout'&&user&&<CheckoutView cart={cart} addresses={addresses} goAddresses={()=>setView('addresses')} goCart={()=>setView('cart')} onSuccess={o=>{setLastOrder(o);setCart(null);void loadCart();void loadOrders();void loadCoupon();setView('success')}} showToast={showToast}/>}
      {view==='success'&&lastOrder&&<section className="panel success" aria-live="polite">
        <div className="big">✅</div><h2>{tt('store.app.your-order-was-received-successfully')}</h2>
        <p>{tt('store.app.your-order-number')}</p><p className="order-num">{lastOrder.orderNumber}</p>
        {lastOrder.paymentMethod==='manual_transfer'
          ?<><p>{tt('store.app.you-chose')}{' '}<b>{tt('store.app.manual-transfer')}</b>{tt('store.app.total')}{' '}<b>{yer(lastOrder.totalYer)}</b>{tt('store.app.transfer-the-exact-amount-to-the')}</p></>
          :<p>{tt('store.app.total-on-delivery')}{' '}<b>{yer(lastOrder.totalYer)}</b>{' '}{tt('store.app.have-the-cash-ready-for-the')}</p>}
        <div className="row" style={{justifyContent:'center'}}>
          <button className="btn" onClick={()=>{void loadOrders();setView('orders')}}>{lastOrder.paymentMethod==='manual_transfer'?tt('store.app.view-transfer-instructions-and-upload-the'):tt('store.app.track-my-order')}</button>
          <button className="btn btn-ghost" onClick={()=>setView('home')}>{tt('store.app.continue-shopping')}</button>
        </div></section>}
      {view==='orders'&&user&&<OrdersView orders={orders} reload={loadOrders} showToast={showToast} onCartUpdated={setCart} onGoCart={()=>{void loadCart();setView('cart')}}/>}
      {view==='questions'&&user&&<MyQuestionsView showToast={showToast}/>}
      {view==='storeFollows'&&user&&<StoreFollowsView showToast={showToast}/>}
      {view==='savedSearches'&&user&&<SavedSearchesView showToast={showToast}/>}
      {view==='recentlyViewed'&&user&&<RecentlyViewedView showToast={showToast}/>}
      {view==='savedLists'&&user&&<SavedListsView showToast={showToast} goCart={()=>{void loadCart();setView('cart')}}/>}
      {view==='afterSales'&&user&&<AfterSalesView orders={orders} showToast={showToast}/>}
      {view==='support'&&user&&<SupportView orders={orders} showToast={showToast}/>}
      {view==='addresses'&&user&&<AddressesView addresses={addresses} reload={loadAddresses} user={user} showToast={showToast}/>}
      {view==='notifications'&&user&&<div style={{marginTop:24}}><NotificationCenter onUnreadChange={setUnreadCount} onNavigate={(link)=>{if(link.startsWith('/orders')){void loadOrders();setView('orders')}else if(link.startsWith('/product-questions'))setView('questions');else if(link.startsWith('/support'))setView('support');else if(link.startsWith('/account/security'))setView('security');else if(link.startsWith('/saved-lists')){setView('savedLists')}else if(link.startsWith('/saved-searches')){setView('savedSearches')}else if(link.startsWith('/inventory')){setView('favorites')}else if(link.startsWith('/products/')||link.startsWith('/stores/')){window.location.href=link}else setView('notifications')}}/></div>}
      {view==='seller'&&user&&<SellerApplicationView user={user} showToast={showToast}/>}
      {view==='security'&&user&&<AccountSecurity showToast={showToast} onSignedOut={()=>void logout()}/>}
      {view==='loyalty'&&user&&<LoyaltyView goCart={()=>setView('cart')}/>}
      {view==='wallet'&&user&&<WalletView goCart={()=>setView('cart')}/>}
      {view==='invoices'&&user&&<InvoicesView variant="customer" showToast={showToast}/>}
      {view==='referrals'&&user&&<ReferralsView showToast={showToast}/>}
    </main>
    {(offlineQueue.length>0||offlineConflicts.length>0)&&<section className="panel" style={{marginTop:24}} aria-live="polite">
      <h2>{tt('store.app.sync-your-local-actions')}</h2>
      {offlineQueue.length>0&&<><p>{tt('store.app.you-have')}{' '}{offlineQueue.length}{' '}{tt('store.app.locally-saved-action-s-favorites-cart')}</p>
      <ul>{offlineQueue.map(a=><li key={a.key}>{a.type.startsWith('favorite')?tt('store.app.favorite-2'):tt('store.app.cart')}: {dataText(a.productNameAr, a.productNameEn) ||a.productId}{a.quantity?` × ${a.quantity}`:''}</li>)}</ul>
      <button className="btn btn-sm" disabled={syncing||!user} onClick={()=>void syncOfflineQueue()}>{syncing?tt('store.app.syncing'):tt('store.app.sync-now')}</button></>}
      {offlineConflicts.map(c=><div key={c.key} className="line">
        <div><b>{dataText(c.productNameAr, c.productNameEn) ||c.productId}</b><div className="stock-low">⚠️ {c.messageAr}</div></div>
        <div className="row">
          {c.code==='PRICE_CHANGED'&&c.currentUnitPriceYer!==undefined&&<button className="btn btn-sm" onClick={()=>{persistConflicts(offlineConflicts.filter(x=>x.key!==c.key));if(queueOffline({type:'cart.add',productId:c.productId,variantId:c.variantId,quantity:c.quantity??1,expectedUnitPriceYer:c.currentUnitPriceYer,productNameAr:c.productNameAr,productNameEn:c.productNameEn}))showToast(tt('store.app.will-sync-at-the-current-price'))}}>{tt('store.app.confirm-at-the-current-price')}{' '}{yer(c.currentUnitPriceYer)}</button>}
          {c.code==='INSUFFICIENT_STOCK'&&(c.availableStock??0)>0&&<button className="btn btn-sm" onClick={()=>{persistConflicts(offlineConflicts.filter(x=>x.key!==c.key));if(queueOffline({type:'cart.add',productId:c.productId,variantId:c.variantId,quantity:c.availableStock,expectedUnitPriceYer:c.currentUnitPriceYer,productNameAr:c.productNameAr,productNameEn:c.productNameEn}))showToast(tt('store.app.will-sync-with-the-available-quantity'))}}>{tt('store.app.add-the-available')}{c.availableStock})</button>}
          <button className="btn btn-ghost btn-sm" onClick={()=>persistConflicts(offlineConflicts.filter(x=>x.key!==c.key))}>{tt('store.app.ignore')}</button>
        </div>
      </div>)}
    </section>}
    <nav className="bottom-nav" aria-label={t('nav.store.label')}>
      <button aria-current={view==='home'?'page':undefined} onClick={()=>setView('home')}><span className="bn-icon" aria-hidden>⌂</span>{t('nav.store.home')}</button>
      <button aria-current={view==='favorites'?'page':undefined} onClick={()=>requireLogin('favorites')}><span className="bn-icon" aria-hidden>♡</span>{t('nav.store.favorites')}</button>
      <button aria-current={view==='cart'?'page':undefined} onClick={()=>requireLogin('cart')}><span className="bn-icon" aria-hidden>🛒</span>{t('common.cart')}{cart&&cart.totalQuantity>0?` (${cart.totalQuantity})`:''}</button>
      <button aria-current={view==='orders'?'page':undefined} onClick={()=>requireLogin('orders')}><span className="bn-icon" aria-hidden>▣</span>{t('nav.store.orders')}</button>
      <button aria-current={view==='notifications'?'page':undefined} onClick={()=>requireLogin('notifications')}><span className="bn-icon" aria-hidden>🔔</span>{t('common.notifications')}{unread>0?` (${unread})`:''}</button>
    </nav>
    <footer className="footer"><div className="wrap">{tt('store.app.yemen-market-sanaa-pilot-launch-cash')}<ContentFooterLinks audience="store"/></div></footer>
    {toast&&<div className={`toast${toast.err?' err':''}`} role="status">{toast.msg}</div>}
  </>);
}

function LoginView({onDone,showToast}:{onDone:(u:User)=>void;showToast:(m:string,e?:boolean)=>void}){
  const[phone,setPhone]=useState('');const[code,setCode]=useState('');const[referralCode,setReferralCode]=useState(()=>{try{return new URLSearchParams(window.location.search).get('ref')??''}catch{return ''}});const[devOtp,setDevOtp]=useState('');const[busy,setBusy]=useState(false);const[sent,setSent]=useState(false);const[reactivate,setReactivate]=useState(false);
  const request=async()=>{setBusy(true);try{const r=await api<{data:{devOtp?:string;isDemoOtp?:boolean}}>('auth/otp/request',{method:'POST',body:JSON.stringify({phone})});setSent(true);setDevOtp(r.data.devOtp??'');showToast(r.data.devOtp?tt('store.app.a-demo-code-appeared-below-the'):tt('store.app.verification-code-sent'))}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-request-the-code'),true)}finally{setBusy(false)}};
  const verify=async()=>{setBusy(true);try{const r=await api<{data:{user:User;referral?:{status:string;messageAr?:string;isDemo?:boolean}}}>('auth/otp/verify',{method:'POST',body:JSON.stringify({phone,code,reactivate,...(referralCode.trim()?{referralCode:referralCode.trim().toUpperCase()}:{})})});if(r.data.referral)showToast(r.data.referral.status==='attributed'?tt('store.app.your-referral-was-attributed-successfully',{v0:String(r.data.referral.isDemo?tt('store.app.labelled-demo-the-reward-is-in'):'')}):(r.data.referral.messageAr??tt('store.app.the-referral-was-not-attributed')),r.data.referral.status!=='attributed');onDone(r.data.user)}catch(e){showToast(e instanceof Error?e.message:tt('store.app.incorrect-code'),true)}finally{setBusy(false)}};
  return(<section className="panel" style={{maxWidth:520,margin:'34px auto'}}>
    <h2>{tt('store.app.customer-sign-in-with-phone-number')}</h2>
    <p>{tt('store.app.no-password-we-send-a-6')}</p>
    <form onSubmit={e=>{e.preventDefault();void(sent?verify():request())}}>
      <label className="field">{tt('store.app.yemeni-phone-number')}<input dir="ltr" inputMode="tel" autoComplete="tel" placeholder="77xxxxxxx" value={phone} onChange={e=>setPhone(e.target.value)} required/></label>
      <label className="field">{tt('store.app.referral-code-optional-for-a-new')}<input dir="ltr" autoComplete="off" placeholder="YM-XXXXXXXXXX" value={referralCode} onChange={e=>setReferralCode(e.target.value.toUpperCase())}/></label>
      {sent&&<label className="field">{tt('store.app.verification-code')}<input dir="ltr" inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" value={code} onChange={e=>setCode(e.target.value)} required/></label>}
      {devOtp&&<p className="coupon-banner">{tt('store.app.your-demo-code')}{' '}<b dir="ltr">{devOtp}</b></p>}
      {sent&&<label className="row"><input type="checkbox" checked={reactivate} onChange={e=>setReactivate(e.target.checked)}/><span>{tt('store.app.my-account-is-deactivated-or-pending')}</span></label>}
      <button className="btn" disabled={busy} type="submit">{busy?tt('store.app.working'):sent?tt('store.app.confirm-sign-in'):tt('store.app.send-verification-code')}</button>
      {sent&&<button className="btn btn-ghost" type="button" disabled={busy} onClick={()=>void request()} style={{marginInlineStart:8}}>{tt('store.app.resend')}</button>}
    </form></section>);
}

function AvailableOffers({onPick}:{onPick:(code:string)=>void}){
  const[offers,setOffers]=useState<AvailableCoupon[]>([]);
  useEffect(()=>{api<{data:AvailableCoupon[]}>('coupons/available').then(r=>setOffers(r.data)).catch(()=>setOffers([]))},[]);
  if(offers.length===0)return null;
  return(<div aria-label={tt('store.app.offers-available-to-you')} style={{marginTop:14}}>
    <b>{tt('store.app.offers-available-to-you-2')}</b>
    <div className="chips" style={{marginTop:8}}>
      {offers.map(o=><button key={o.code} type="button" className="chip" title={availableCouponLabel(o)} onClick={()=>onPick(o.code)}>
        <span dir="ltr">{o.code}</span> — {dataText(o.titleAr, o.titleEn) ||availableCouponLabel(o)}{o.visibility==='private'?tt('store.app.private-for-you'):''}{o.isDemo?tt('store.app.demo'):''}
      </button>)}
    </div>
    <p className="seller">{tt('store.app.tap-an-offer-to-fill-in')}</p>
  </div>);
}

function CartView({cart,addresses,couponStatus,reload,setCart,goCheckout,goHome,goAddresses,showToast}:{cart:CartSummary|null;addresses:Address[];couponStatus:CouponStatus|null;reload:()=>Promise<void>;setCart:(c:CartSummary)=>void;goCheckout:()=>void;goHome:()=>void;goAddresses:()=>void;showToast:(m:string,e?:boolean)=>void}){
  const[addressId,setAddressId]=useState('');const[coupon,setCoupon]=useState('');const[preview,setPreview]=useState<CartSummary|null>(null);const[busy,setBusy]=useState(false);const[couponError,setCouponError]=useState('');
  useEffect(()=>{void reload()},[reload]);
  const shown=preview??cart;
  const setQty=async(productId:string,variantId:string,quantity:number)=>{setBusy(true);try{const r=await api<{data:CartSummary}>(`cart/items/${productId}/${variantId}`,{method:'PATCH',body:JSON.stringify({quantity})});setCart(r.data);setPreview(null)}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-update-it'),true)}finally{setBusy(false)}};
  const remove=async(productId:string,variantId:string)=>{setBusy(true);try{const r=await api<{data:CartSummary}>(`cart/items/${productId}/${variantId}`,{method:'DELETE'});setCart(r.data);setPreview(null)}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-delete-it'),true)}finally{setBusy(false)}};
  const saveKeys=useRef<Record<string,string>>({});
  const saveForLater=async(productId:string,variantId:string)=>{const scope=`${productId}:${variantId}`;if(!saveKeys.current[scope])saveKeys.current[scope]=`save-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;setBusy(true);try{const r=await api<{data:{cart:CartSummary}}>(`cart/items/${productId}/${variantId}/save-for-later`,{method:'POST',body:JSON.stringify({idempotencyKey:saveKeys.current[scope]})});delete saveKeys.current[scope];setCart(r.data.cart);setPreview(null);showToast(tt('store.savedLists.savedForLater'))}catch(e){showToast(e instanceof Error?e.message:tt('store.savedLists.failed'),true)}finally{setBusy(false)}};
  const applyPreview=async(code?:string)=>{setBusy(true);setCouponError('');try{const r=await api<{data:CartSummary}>('checkout/preview',{method:'POST',body:JSON.stringify({...(addressId?{addressId}:{}),...((code??coupon).trim()?{couponCode:(code??coupon).trim()}:{})})});setPreview(r.data);showToast(r.data.discountYer>0||(r.data.couponDeliveryDiscountYer??0)>0?tt('store.app.coupon-applied-items-discount-and-delivery',{v0:String(yer(r.data.discountYer)),v1:String(yer(r.data.couponDeliveryDiscountYer??0))}):tt('store.app.preview-updated'))}catch(e){const m=e instanceof Error?e.message:tt('store.app.could-not-preview');setCouponError(m);showToast(m,true)}finally{setBusy(false)}};
  if(!shown)return<div className="state"><div className="big">🧺</div><p>{tt('store.app.loading-your-cart')}</p></div>;
  if(shown.items.length===0)return<div className="state"><div className="big">🧺</div><p>{tt('store.app.your-cart-is-empty-start-with')}</p><button className="btn" onClick={goHome}>{tt('store.app.browse-products')}</button></div>;
  return(<section className="panel" style={{marginTop:24}}><h2>{tt('store.app.shopping-cart')}</h2>
    <p className="seller">{tt('store.app.cartCopyAllToFavoritesNote')}</p><p className="seller">{tt('store.app.cartCopyAllToCompareNote')}</p>
    <div className="card-actions"><button className="btn btn-ghost btn-sm" disabled={busy} onClick={async()=>{setBusy(true);try{await api('customer/cart/copy-to-favorites',{method:'POST',body:JSON.stringify({idempotencyKey:`cartfav-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.cartCopiedToFavorites'))}catch(e){showToast(e instanceof Error?e.message:tt('store.app.cartCopyAllToFavorites'),true)}finally{setBusy(false)}}}>{tt('store.app.cartCopyAllToFavorites')}</button><button className="btn btn-ghost btn-sm" disabled={busy} onClick={async()=>{setBusy(true);try{await api('customer/cart/copy-to-compare',{method:'POST',body:JSON.stringify({idempotencyKey:`cartcompare-${Date.now()}-${Math.random().toString(36).slice(2,10)}`})});showToast(tt('store.app.cartCopiedToCompare'))}catch(e){showToast(e instanceof Error?e.message:tt('store.app.cartCopyAllToCompare'),true)}finally{setBusy(false)}}}>{tt('store.app.cartCopyAllToCompare')}</button></div>
    {shown.items.map(l=><div className="line" key={`${l.productId}-${l.variantId}`}>
      <div><b>{dataText(l.productNameAr, l.productNameEn) ||tt('store.app.product')}</b>{dataText(l.variantNameAr, l.variantNameEn)&&<span> — {dataText(l.variantNameAr, l.variantNameEn)}</span>}
        <div className="seller">{l.currentUnitPriceYer!==null?yer(l.currentUnitPriceYer):tt('store.app.currently-unavailable-2')}{l.priceChanged&&tt('store.app.price-changed-since-adding')}</div>
        {l.warnings.map(w=><div key={w.code} className="stock-low">⚠️ {dataText(w.messageAr, w.messageEn)}</div>)}
      </div>
      <div className="row">
        <span className="qty"><button aria-label={tt('store.product.decrease-quantity')} disabled={busy} onClick={()=>void setQty(l.productId,l.variantId,l.quantity-1)}>−</button><b>{l.quantity}</b><button aria-label={tt('store.product.increase-quantity')} disabled={busy} onClick={()=>void setQty(l.productId,l.variantId,l.quantity+1)}>+</button></span>
        <b>{yer(l.lineTotalYer)}</b>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void saveForLater(l.productId,l.variantId)}>{tt('store.savedLists.saveForLater')}</button>
        <button className="btn btn-danger btn-sm" disabled={busy} onClick={()=>void remove(l.productId,l.variantId)}>{tt('store.app.delete')}</button>
      </div></div>)}
    <div className="form-grid" style={{marginTop:18}}>
      <label className="field">{tt('store.app.delivery-address')}{' '}{addresses.length===0?<span>{tt('store.app.no-saved-addresses-yet')}{' '}<button type="button" className="btn btn-ghost btn-sm" onClick={goAddresses}>{tt('store.app.add-your-address')}</button></span>
        :<select value={addressId} onChange={e=>{setAddressId(e.target.value);setPreview(null)}}><option value="">{tt('store.app.default-address')}</option>{addresses.map(a=><option key={a.id} value={a.id}>{a.label??a.recipientName} — {a.street}{a.isDefault?tt('store.app.default'):''}</option>)}</select>}
      </label>
      <label className="field">{tt('store.app.discount-coupon')}{couponStatus?.eligible&&<span className="seller">{tt('store.app.you-have-a-first-order-coupon')}{' '}{couponStatus.code}</span>}
        <span className="row"><input dir="ltr" placeholder="FIRST10" value={coupon} onChange={e=>setCoupon(e.target.value)}/><button type="button" className="btn btn-gold btn-sm" disabled={busy} onClick={()=>void applyPreview()}>{tt('store.app.preview-discount')}</button></span>
      </label>
    </div>
    <AvailableOffers onPick={(code)=>{setCoupon(code);void applyPreview(code)}}/>
    {couponError&&<p className="stock-low" role="alert">⚠️ {couponError}</p>}
    <div className="totals" aria-live="polite">
      <div className="spread"><span>{tt('store.app.products-subtotal')}</span><b>{yer(shown.subtotalYer)}</b></div>
      {shown.discountYer>0&&<div className="spread"><span>{tt('store.app.coupon-discount')}{shown.coupon?` (${shown.coupon.code})`:''}{shown.coupon?.eligibleSubtotalYer!==undefined?tt('store.app.on-eligible-items',{v0:String(yer(shown.coupon.eligibleSubtotalYer))}):''}</span><b>− {yer(shown.discountYer)}</b></div>}
      {(shown.couponDeliveryDiscountYer??0)>0&&<div className="spread"><span>{tt('store.app.coupon-delivery-waiver')}</span><b>− {yer(shown.couponDeliveryDiscountYer??0)}</b></div>}
      <div className="spread"><span>{tt('store.app.estimated-delivery-fee')}</span><b>{shown.deliveryFeeEstimateYer===null?tt('store.app.calculated-after-choosing-an-address'):shown.deliveryFeeEstimateYer===0?tt('store.app.free'):yer(shown.deliveryFeeEstimateYer)}</b></div>
      <div className="spread grand"><span>{tt('store.invoices.total')}</span><span>{yer(shown.totalEstimateYer)}</span></div>
    </div>
    {shown.deliveryFee&&(shown.deliveryFee.explanationAr||shown.deliveryFee.explanationEn)&&<p className="seller">{dataText(shown.deliveryFee.explanationAr, shown.deliveryFee.explanationEn)}{shown.deliveryFee.freeThresholdYer!==null?tt('store.app.free-delivery-at-or-more-after',{v0:String(yer(shown.deliveryFee.freeThresholdYer))}):tt('store.app.no-free-delivery-threshold-for-this')}{shown.deliveryFee.isDemo?tt('store.app.labelled-demo-rule-for-local-testing'):''}</p>}
    {shown.checkoutBlockers.map(b=><p key={b.code} className="stock-low">⚠️ {dataText(b.messageAr, b.messageEn)}</p>)}
    <div className="row" style={{marginTop:16}}>
      <button className="btn btn-gold" disabled={!shown.canCheckout||addresses.length===0} onClick={goCheckout}>{tt('store.app.checkout-and-choose-a-payment-method')}</button>
      <button className="btn btn-ghost" onClick={goHome}>{tt('store.app.continue-shopping')}</button>
    </div>
    {addresses.length===0&&<p className="seller">{tt('store.app.add-a-delivery-address-first-so')}</p>}
  </section>);
}

function CheckoutView({cart,addresses,goAddresses,goCart,onSuccess,showToast}:{cart:CartSummary|null;addresses:Address[];goAddresses:()=>void;goCart:()=>void;onSuccess:(o:Order)=>void;showToast:(m:string,e?:boolean)=>void}){
  const[addressId,setAddressId]=useState('');const[coupon,setCoupon]=useState('');const[notes,setNotes]=useState('');const[busy,setBusy]=useState(false);const[loyaltyPoints,setLoyaltyPoints]=useState('');const[walletAmount,setWalletAmount]=useState('');
  const[preview,setPreview]=useState<CartSummary|null>(null);const[couponError,setCouponError]=useState('');
  const[method,setMethod]=useState<PaymentMethod>('cod');const[windowCode,setWindowCode]=useState('');const[windowDate,setWindowDate]=useState('');
  const[accounts,setAccounts]=useState<TransferAccount[]|null>(null);
  const[accountId,setAccountId]=useState('');const[consentAllowed,setConsentAllowed]=useState(true);
  const idemKey=useRef(`store-${Date.now()}-${Math.random().toString(36).slice(2,12)}`);
  const chosen=addressId||addresses.find(a=>a.isDefault)?.id||addresses[0]?.id||'';
  const shown=preview??cart;
  const chosenAccount=accounts?.find(a=>a.id===accountId)??accounts?.[0];
  const doPreview=async(code?:string,points?:number,walletYer?:number)=>{setCouponError('');const pts=points??(Number(loyaltyPoints)||0);const wal=walletYer??(Number(walletAmount)||0);try{const r=await api<{data:CartSummary}>('checkout/preview',{method:'POST',body:JSON.stringify({addressId:chosen,...((code??coupon).trim()?{couponCode:(code??coupon).trim()}:{}),...(pts>0?{loyaltyPointsToRedeem:pts}:{}),...(wal>0?{walletAmountYer:wal}:{}),...(windowCode&&windowDate?{deliveryWindow:{date:windowDate,code:windowCode}}:{})})});setPreview(r.data)}catch(e){const m=e instanceof Error?e.message:tt('store.app.could-not-preview');setCouponError(m);showToast(m,true)}};
  useEffect(()=>{if(chosen)void doPreview()},[chosen]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{if(chosen&&windowCode&&windowDate)void doPreview()},[windowCode,windowDate]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{api<{data:TransferAccount[]}>('payment-methods/manual-transfer/accounts')
    .then(r=>{setAccounts(r.data);setAccountId(r.data[0]?.id??'')})
    .catch(()=>setAccounts([]))},[]);
  // أي تغيير في بصمة الطلب يحتاج مفتاح عدم تكرار جديداً.
  useEffect(()=>{idemKey.current=`store-${Date.now()}-${Math.random().toString(36).slice(2,12)}`},[method,accountId,chosen,coupon,loyaltyPoints,walletAmount,windowCode,windowDate]);
  const manualUnavailable=accounts!==null&&!canChooseManualTransfer(accounts);
  const submit=async()=>{if(busy)return;
    if(!navigator.onLine){showToast(tt('store.app.checkout-and-payment-require-a-connection'),true);return}
    if(method==='manual_transfer'&&!chosenAccount){showToast(tt('store.app.no-active-transfer-account-now-choose'),true);return}
    setBusy(true);
    try{const r=await api<{data:Order;meta:{idempotentReplay:boolean}}>('checkout',{method:'POST',headers:{'idempotency-key':idemKey.current},body:JSON.stringify(buildCheckoutBody({addressId:chosen,paymentMethod:method,transferAccountId:chosenAccount?.id,couponCode:coupon,notes,loyaltyPointsToRedeem:Number(loyaltyPoints)||0,walletAmountYer:Number(walletAmount)||0,...(windowCode&&windowDate?{deliveryWindow:{date:windowDate,code:windowCode}}:{})}))});
      onSuccess(r.data);}
    catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-complete-the-order-your'),true);setBusy(false)}};
  if(addresses.length===0)return<div className="state"><div className="big">📍</div><p>{tt('store.app.you-need-a-delivery-address-to')}</p><button className="btn" onClick={goAddresses}>{tt('store.app.add-your-address')}</button></div>;
  return(<section className="panel" style={{marginTop:24,maxWidth:760,marginInline:'auto'}}><h2>{tt('store.app.checkout-payment-method')}</h2>
    <label className="field">{tt('store.app.delivery-address')}<select value={chosen} onChange={e=>setAddressId(e.target.value)}>{addresses.map(a=><option key={a.id} value={a.id}>{a.label??a.recipientName} — {a.street}{a.landmark?tt('store.app.text',{v0:String(a.landmark)}):''}{a.isDefault?tt('store.app.default'):''}</option>)}</select></label>
    <fieldset className="field" style={{border:'1px solid var(--line,#ddd)',borderRadius:12,padding:14}}>
      <legend><b>{tt('store.app.payment-method')}</b></legend>
      <label className="row" style={{marginBottom:10}}><input type="radio" name="pay-method" checked={method==='cod'} onChange={()=>setMethod('cod')}/> <span><b>{tt('store.app.cash-on-delivery-2')}</b>{' '}{tt('store.app.you-pay-the-courier-in-cash')}</span></label>
      <label className="row"><input type="radio" name="pay-method" checked={method==='manual_transfer'} disabled={manualUnavailable} onChange={()=>setMethod('manual_transfer')}/> <span><b>{tt('store.app.manual-transfer-with-receipt')}</b>{' '}{tt('store.app.you-transfer-the-amount-to-an')}</span></label>
      {accounts===null&&<p className="seller">{tt('store.app.loading-available-transfer-accounts')}</p>}
      {manualUnavailable&&<p className="stock-low">{tt('store.app.no-active-transfer-account-has-been')}</p>}
      {method==='manual_transfer'&&accounts&&accounts.length>0&&<>
        <label className="field" style={{marginTop:12}}>{tt('store.app.transfer-account')}<select value={chosenAccount?.id??''} onChange={e=>setAccountId(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{dataText(a.providerNameAr, a.providerNameEn)} — {a.accountHolderName}{a.isDemo?tt('store.content.demo'):''}</option>)}</select></label>
        {chosenAccount&&<div className="coupon-banner" role="status">
          {chosenAccount.isDemo&&<p><b>{tt('store.app.labelled-demo-account-for-testing-only')}</b></p>}
          <p>{dataText(chosenAccount.providerNameAr, chosenAccount.providerNameEn)}{' '}{tt('store.app.in-the-name-of')}{' '}{chosenAccount.accountHolderName}{' '}{tt('store.app.number')}{' '}<b dir="ltr">{chosenAccount.accountNumberDisplay}</b></p>
          <p>{dataText(chosenAccount.instructionsAr, chosenAccount.instructionsEn)}</p>
          <p className="seller">{tt('store.app.a-snapshot-of-these-instructions-will')}</p>
        </div>}
      </>}
    </fieldset>
    <label className="field">{tt('store.app.discount-coupon-optional')}<span className="row"><input dir="ltr" placeholder="FIRST10" value={coupon} onChange={e=>setCoupon(e.target.value)}/><button type="button" className="btn btn-ghost btn-sm" onClick={()=>void doPreview()}>{tt('store.app.apply-preview')}</button></span></label>
    <AvailableOffers onPick={(code)=>{setCoupon(code);void doPreview(code)}}/>
    {shown?.loyalty&&<fieldset className="field" style={{border:'1px solid var(--line,#ddd)',borderRadius:12,padding:14}}>
      <legend><b>{tt('store.app.loyalty-points')}{shown.loyalty.isDemo?tt('store.referrals.labelled-demo-2'):''}</b></legend>
      <p className="seller">{dataText(shown.loyalty.disclaimerAr, shown.loyalty.disclaimerEn)}</p>
      {shown.loyalty.appliesToYou?<>
        <p>{tt('store.app.your-balance')}{' '}{shown.loyalty.balancePoints}{' '}{tt('store.app.points-maximum-redemption-for-this-order')}{' '}{shown.loyalty.maxPoints}{' '}{tt('store.app.points-discount')}{' '}{yer(shown.loyalty.maxDiscountYer)}{tt('store.app.minimum')}{' '}{shown.loyalty.minRedeemPoints}{' '}{tt('store.app.in-multiples-of')}{' '}{shown.loyalty.redeemStepPoints}{' '}{tt('store.app.one-point')}{yer(shown.loyalty.redeemYerPerPoint)}{' '}{tt('store.app.capped-at')}{' '}{shown.loyalty.maxRedeemPercent}{tt('store.app.of-items-after-the-coupon')}</p>
        <span className="row"><input inputMode="numeric" dir="ltr" placeholder="0" aria-label={tt('store.app.points-to-redeem')} value={loyaltyPoints} onChange={e=>setLoyaltyPoints(e.target.value.replace(/[^0-9]/g,''))}/><button type="button" className="btn btn-ghost btn-sm" onClick={()=>void doPreview()}>{tt('store.app.preview-points-discount')}</button>{shown.loyalty.maxPoints>0&&<button type="button" className="btn btn-ghost btn-sm" onClick={()=>{setLoyaltyPoints(String(shown.loyalty!.maxPoints));void doPreview(undefined,shown.loyalty!.maxPoints)}}>{tt('store.app.use-the-maximum')}</button>}</span>
        {Number(loyaltyPoints)>0&&loyaltyRedeemHint(Number(loyaltyPoints),shown.loyalty)&&<p className="stock-low" role="alert">⚠️ {loyaltyRedeemHint(Number(loyaltyPoints),shown.loyalty)}</p>}
      </>:<p className="seller">{shown.loyalty.isEnabled?tt('store.app.the-program-s-current-scope-does'):tt('store.app.the-points-program-is-currently-disabled')}{' '}{tt('store.app.your-demo-balance')}{' '}{shown.loyalty.balanceDemoPoints}{' '}{tt('store.app.and-real-balance')}{' '}{shown.loyalty.balanceRealPoints}{' '}{tt('store.app.are-always-separate')}</p>}
    </fieldset>}
    {shown?.wallet&&<fieldset className="field" style={{border:'1px solid var(--line,#ddd)',borderRadius:12,padding:14}}>
      <legend><b>{tt('store.app.my-cash-wallet')}{shown.wallet.isDemo?tt('store.referrals.labelled-demo-2'):''}</b></legend>
      <p className="seller">{dataText(shown.wallet.disclaimerAr, shown.wallet.disclaimerEn)}</p>
      {shown.wallet.appliesToYou?<>
        <p>{tt('store.app.your-available-balance')}{' '}{yer(shown.wallet.availableYer)}{' '}{tt('store.app.maximum-wallet-payment-for-this-order')}{' '}{yer(shown.wallet.maxWalletYer)}{' '}{tt('store.app.per-order-spend-limit')}{' '}{yer(shown.wallet.maxSpendPerOrderYer)}{tt('store.app.payment-can-be-partial-or-full')}</p>
        <span className="row"><input inputMode="numeric" dir="ltr" placeholder="0" aria-label={tt('store.app.wallet-payment-amount')} value={walletAmount} onChange={e=>setWalletAmount(e.target.value.replace(/[^0-9]/g,''))}/><button type="button" className="btn btn-ghost btn-sm" onClick={()=>void doPreview()}>{tt('store.app.preview-wallet-payment')}</button>{shown.wallet.maxWalletYer>0&&<button type="button" className="btn btn-ghost btn-sm" onClick={()=>{setWalletAmount(String(shown.wallet!.maxWalletYer));void doPreview(undefined,undefined,shown.wallet!.maxWalletYer)}}>{tt('store.app.pay-the-maximum-from-the-wallet')}</button>}</span>
        {Number(walletAmount)>0&&walletSpendHint(Number(walletAmount),shown.wallet)&&<p className="stock-low" role="alert">⚠️ {walletSpendHint(Number(walletAmount),shown.wallet)}</p>}
        {shown.wallet.requestedYer>0&&<p>{tt('store.app.from-the-wallet')}{' '}{yer(shown.wallet.requestedYer)}{' '}{tt('store.app.remaining')}{' '}{yer(shown.wallet.amountDueEstimateYer)} {shown.wallet.amountDueEstimateYer===0?tt('store.app.no-cash-on-delivery-and-no'):method==='manual_transfer'?tt('store.app.transferred-manually-with-a-receipt'):tt('store.app.paid-in-cash-on-delivery')}.</p>}
      </>:<p className="seller">{shown.wallet.isEnabled?tt('store.app.the-wallet-s-current-scope-does'):tt('store.app.the-cash-wallet-is-currently-disabled')}{' '}{tt('store.app.your-demo-balance')}{' '}{yer(shown.wallet.availableDemoYer)}{' '}{tt('store.app.and-real-balance')}{' '}{yer(shown.wallet.availableRealYer)}{' '}{tt('store.app.are-always-separate-with-no-cash')}</p>}
    </fieldset>}
    {couponError&&<p className="stock-low" role="alert">⚠️ {couponError}</p>}
    <fieldset className="field" style={{border:'1px solid var(--line,#ddd)',borderRadius:12,padding:14}}>
      <legend><b>{tt('store.deliveryWindow.title')}</b></legend>
      <p className="seller">{tt('store.deliveryWindow.intro')}</p>
      <label className="field">{tt('store.deliveryWindow.title')}<select value={windowCode} onChange={e=>setWindowCode(e.target.value)}>
        <option value="">{tt('store.deliveryWindow.none')}</option>
        {(['morning','afternoon','evening','any'] as const).map(c=><option key={c} value={c}>{tt(`store.deliveryWindow.${c}`)}</option>)}
      </select></label>
      {windowCode&&<label className="field">{tt('store.deliveryWindow.date')}<input type="date" value={windowDate} onChange={e=>setWindowDate(e.target.value)}/></label>}
    </fieldset>
    <label className="field">{tt('store.app.notes-for-the-courier-optional')}<textarea rows={2} value={notes} onChange={e=>setNotes(e.target.value)} placeholder={tt('store.app.example-call-before-arriving')}/></label>
    {shown&&<div className="totals" aria-live="polite">
      <div className="spread"><span>{tt('store.app.products-subtotal')}</span><b>{yer(shown.subtotalYer)}</b></div>
      {shown.discountYer>0&&<div className="spread"><span>{tt('store.app.coupon-discount')}{shown.coupon?` (${shown.coupon.code})`:''}</span><b>− {yer(shown.discountYer)}</b></div>}
      {(shown.couponDeliveryDiscountYer??0)>0&&<div className="spread"><span>{tt('store.app.coupon-delivery-waiver')}</span><b>− {yer(shown.couponDeliveryDiscountYer??0)}</b></div>}
      {(shown.loyaltyDiscountYer??0)>0&&<div className="spread"><span>{tt('store.app.loyalty-points-discount')}{shown.loyalty?tt('store.app.points',{v0:String(shown.loyalty.requestedPoints),v1:String(shown.loyalty.isDemo?tt('store.app.demo-2'):'')}):''}</span><b>− {yer(shown.loyaltyDiscountYer??0)}</b></div>}
      <div className="spread"><span>{tt('store.app.delivery-fee')}</span><b>{shown.deliveryFeeEstimateYer===null?'—':shown.deliveryFeeEstimateYer===0?tt('store.app.free'):yer(shown.deliveryFeeEstimateYer)}</b></div>
      {shown.deliveryWindow&&<div className="spread"><span>{tt('store.deliveryWindow.preview')}</span><b>{shown.deliveryWindow.date} · {dataText(shown.deliveryWindow.labelAr,shown.deliveryWindow.labelEn)}</b></div>}
      {shown.deliveryWindow&&<p className="seller">{dataText(shown.deliveryWindow.noteAr,shown.deliveryWindow.noteEn)}</p>}
      {(shown.wallet?.requestedYer??0)>0&&<div className="spread"><span>{tt('store.app.from-your-wallet')}{shown.wallet?.isDemo?tt('store.app.demo-3'):''}{' '}{tt('store.app.held-with-the-order')}</span><b>− {yer(shown.wallet?.requestedYer??0)}</b></div>}
      <div className="spread grand"><span>{(shown.wallet?.requestedYer??0)>0&&shown.wallet?.amountDueEstimateYer===0?tt('store.app.paid-in-full-from-the-wallet'):method==='manual_transfer'?tt('store.app.remaining-amount-to-transfer-exactly'):tt('store.app.remaining-amount-you-pay-in-cash')}</span><span>{yer(shown.wallet?.requestedYer?shown.wallet.amountDueEstimateYer:shown.totalEstimateYer)}</span></div>
    </div>}
    {shown?.deliveryFee&&(shown.deliveryFee.explanationAr||shown.deliveryFee.explanationEn)&&<p className="seller">{dataText(shown.deliveryFee.explanationAr, shown.deliveryFee.explanationEn)}{shown.deliveryFee.freeThresholdYer!==null?tt('store.app.free-delivery-at-or-more-after',{v0:String(yer(shown.deliveryFee.freeThresholdYer))}):tt('store.app.no-free-delivery-threshold-for-this')}{shown.deliveryFee.isDemo?tt('store.app.labelled-demo-rule-for-local-testing'):''}</p>}
    {shown?.checkoutBlockers.map(b=><p key={b.code} className="stock-low">⚠️ {dataText(b.messageAr, b.messageEn)}</p>)}
    <ConsentPanel source="store" showToast={showToast} onAllowedChange={setConsentAllowed}/>
    <div className="row" style={{marginTop:18}}>
      <button className="btn btn-gold" disabled={busy||!chosen||shown?.canCheckout===false||!consentAllowed} onClick={()=>void submit()}>{busy?tt('store.app.confirming-your-order'):method==='manual_transfer'?tt('store.app.confirm-order-and-start-the-transfer'):tt('store.app.confirm-order')}</button>
      <button className="btn btn-ghost" disabled={busy} onClick={goCart}>{tt('store.app.back-to-cart')}</button>
    </div>
    <p className="seller">{tt('store.app.repeated-tapping-does-not-duplicate-your')}</p>
  </section>);
}


/** الدفعة 72: عرض/تعديل نافذة توصيل مفضلة قبل الإرسال. */
function DeliveryWindowEditor({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[code,setCode]=useState(order.deliveryWindow?.code??'');
  const[date,setDate]=useState(order.deliveryWindow?.date??'');
  const[busy,setBusy]=useState(false);
  const editable=['pending_confirmation','confirmed','preparing'].includes(order.status);
  const save=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/delivery-window`,{method:'PATCH',body:JSON.stringify({deliveryWindow:clear?null:{date,code}})});
    showToast(tt('store.deliveryWindow.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.deliveryWindow.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    {order.deliveryWindow&&<p className="seller">{tt('store.deliveryWindow.current')}: <b>{order.deliveryWindow.date} · {dataText(order.deliveryWindow.labelAr,order.deliveryWindow.labelEn)}</b> — {dataText(order.deliveryWindow.noteAr,order.deliveryWindow.noteEn)}</p>}
    {editable&&<div className="row">
      <select aria-label={tt('store.deliveryWindow.title')} value={code} onChange={e=>setCode(e.target.value)}>
        <option value="">{tt('store.deliveryWindow.none')}</option>
        {(['morning','afternoon','evening','any'] as const).map(c=><option key={c} value={c}>{tt(`store.deliveryWindow.${c}`)}</option>)}
      </select>
      {code&&<input type="date" aria-label={tt('store.deliveryWindow.date')} value={date} onChange={e=>setDate(e.target.value)}/>}
      <button className="btn btn-ghost btn-sm" disabled={busy||!code||!date} onClick={()=>void save()}>{tt('store.deliveryWindow.save')}</button>
      {order.deliveryWindow&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void save(true)}>{tt('store.deliveryWindow.clear')}</button>}
    </div>}
  </div>);
}

/** الدفعة 154: تعديل/مسح ملاحظة توصيل الطلب قبل الإرسال. */
function DeliveryNoteEditor({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[note,setNote]=useState(order.notes??'');
  const[busy,setBusy]=useState(false);
  const editable=['pending_confirmation','confirmed','preparing'].includes(order.status);
  const save=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/delivery-note`,{method:'PATCH',body:JSON.stringify({note:clear?null:note})});
    showToast(tt('store.deliveryNote.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.deliveryNote.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.deliveryNote.title')}</b>{order.notes?`: ${order.notes}`:''} — {tt('store.deliveryNote.note')}</p>
    {editable&&<div className="row">
      <textarea aria-label={tt('store.deliveryNote.title')} rows={2} maxLength={500} value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('store.deliveryNote.placeholder')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy||note.trim()===(order.notes??'')} onClick={()=>void save()}>{tt('store.deliveryNote.save')}</button>
      {order.notes&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void save(true)}>{tt('store.deliveryNote.clear')}</button>}
    </div>}
  </div>);
}

/** الدفعة 158: تفضيل إعادة محاولة بعد تعذر التسليم. */
function DeliveryRetryEditor({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[preference,setPreference]=useState(order.deliveryRetryPreference??'as_soon_as_possible');
  const[note,setNote]=useState(order.deliveryRetryNote??'');
  const[busy,setBusy]=useState(false);
  if(order.status!=='out_for_delivery')return null;
  const save=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/delivery-retry-preference`,{method:'POST',body:JSON.stringify({preference,note:note.trim()||undefined})});
    showToast(tt('store.deliveryRetry.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.deliveryRetry.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.deliveryRetry.title')}</b>{order.deliveryRetryPreference?`: ${tt(`store.deliveryRetry.${order.deliveryRetryPreference}`)}`:''} — {tt('store.deliveryRetry.note')}</p>
    <div className="row">
      <select aria-label={tt('store.deliveryRetry.title')} value={preference} onChange={e=>setPreference(e.target.value)}>
        {(['as_soon_as_possible','tomorrow','contact_me_first'] as const).map(c=><option key={c} value={c}>{tt(`store.deliveryRetry.${c}`)}</option>)}
      </select>
      <input aria-label={tt('store.deliveryRetry.placeholder')} maxLength={500} value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('store.deliveryRetry.placeholder')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void save()}>{tt('store.deliveryRetry.save')}</button>
    </div>
  </div>);
}

/** الدفعة 162: نقطة لقاء العميل أثناء خروج الشحنة. */
function MeetingPointEditor({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[note,setNote]=useState(order.meetingPointNote??'');
  const[busy,setBusy]=useState(false);
  if(order.status!=='out_for_delivery')return null;
  const save=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/meeting-point`,{method:'POST',body:JSON.stringify({note:clear?null:note.trim()})});
    showToast(tt('store.meetingPoint.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.meetingPoint.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.meetingPoint.title')}</b>{order.meetingPointNote?`: ${order.meetingPointNote}`:''} — {tt('store.meetingPoint.note')}</p>
    <div className="row">
      <input aria-label={tt('store.meetingPoint.title')} maxLength={300} value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('store.meetingPoint.placeholder')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy||!note.trim()||note.trim()===(order.meetingPointNote??'')} onClick={()=>void save()}>{tt('store.meetingPoint.save')}</button>
      {order.meetingPointNote&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void save(true)}>{tt('store.meetingPoint.clear')}</button>}
    </div>
  </div>);
}

/** الدفعة 164: إشارة جاهزية العميل للقاء. */
function CustomerReadyPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[busy,setBusy]=useState(false);
  if(order.status!=='out_for_delivery')return null;
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/customer-ready`,{method:'POST',body:'{}'});
    showToast(tt('store.customerReady.done'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.customerReady.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.customerReady.title')}</b> — {tt('store.customerReady.note')}</p>
    {order.customerReady
      ?<p><b>{tt('store.customerReady.done')}</b></p>
      :<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.customerReady.send')}</button>}
  </div>);
}

/** الدفعة 165: طلب العميل مهلة انتظار قصيرة. */
function WaitRequestPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[minutes,setMinutes]=useState(order.waitRequestMinutes??5);
  const[note,setNote]=useState(order.waitRequestNote??'');
  const[busy,setBusy]=useState(false);
  if(order.status!=='out_for_delivery')return null;
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/wait-request`,{method:'POST',body:JSON.stringify({minutes,note:note.trim()||undefined})});
    showToast(tt('store.waitRequest.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.waitRequest.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.waitRequest.title')}</b>{order.waitRequestMinutes?`: ${order.waitRequestMinutes} ${tt('store.waitRequest.minutes')}`:''} — {tt('store.waitRequest.note')}</p>
    <div className="row">
      <select aria-label={tt('store.waitRequest.title')} value={minutes} onChange={e=>setMinutes(Number(e.target.value))}>
        {[5,10,15].map(m=><option key={m} value={m}>{m} {tt('store.waitRequest.minutes')}</option>)}
      </select>
      <input aria-label={tt('store.waitRequest.placeholder')} maxLength={300} value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('store.waitRequest.placeholder')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.waitRequest.send')}</button>
    </div>
  </div>);
}

/** الدفعة 166: تصحيح عنوان التوصيل قبل الإرسال. */
function AddressCorrectionPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[address,setAddress]=useState(order.address??'');
  const[landmark,setLandmark]=useState(order.addressCorrectionLandmark??'');
  const[busy,setBusy]=useState(false);
  if(!['pending_confirmation','confirmed','preparing'].includes(order.status))return null;
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/address-correction`,{method:'POST',body:JSON.stringify({address:address.trim(),landmark:landmark.trim()||undefined})});
    showToast(tt('store.addressCorrection.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.addressCorrection.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.addressCorrection.title')}</b>{order.addressCorrectionCount?` (${order.addressCorrectionCount})`:''} — {tt('store.addressCorrection.note')}</p>
    <div className="row">
      <input aria-label={tt('store.addressCorrection.title')} maxLength={500} value={address} onChange={e=>setAddress(e.target.value)} placeholder={tt('store.addressCorrection.placeholder')}/>
      <input aria-label={tt('store.addressCorrection.landmark')} maxLength={200} value={landmark} onChange={e=>setLandmark(e.target.value)} placeholder={tt('store.addressCorrection.landmark')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy||address.trim().length<3} onClick={()=>void send()}>{tt('store.addressCorrection.send')}</button>
    </div>
  </div>);
}

/** الدفعة 168: إعلان حالة استلام الطلب بعد التسليم. */
function ReceiptConditionPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[condition,setCondition]=useState(order.receiptCondition??'intact');
  const[note,setNote]=useState(order.receiptConditionNote??'');
  const[busy,setBusy]=useState(false);
  if(order.status!=='delivered')return null;
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/receipt-condition`,{method:'POST',body:JSON.stringify({condition,note:note.trim()||undefined})});
    showToast(tt('store.receiptCondition.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.receiptCondition.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.receiptCondition.title')}</b>{order.receiptCondition?`: ${tt(`store.receiptCondition.${order.receiptCondition}`)}`:''} — {tt('store.receiptCondition.note')}</p>
    {!order.receiptCondition&&<div className="row">
      <select aria-label={tt('store.receiptCondition.title')} value={condition} onChange={e=>setCondition(e.target.value)}>
        {(['intact','damaged','missing_items','wrong_items'] as const).map(c=><option key={c} value={c}>{tt(`store.receiptCondition.${c}`)}</option>)}
      </select>
      <input aria-label={tt('store.receiptCondition.placeholder')} maxLength={500} value={note} onChange={e=>setNote(e.target.value)} placeholder={tt('store.receiptCondition.placeholder')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.receiptCondition.send')}</button>
    </div>}
  </div>);
}


/** الدفعة 170: إعلان نقد التسليم والباقي المطلوب. */
function CodChangePanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const due=order.amountDueYer??order.totalYer;
  const[tendered,setTendered]=useState(String(order.codTenderedYer??due));
  const[busy,setBusy]=useState(false);
  if((order.paymentMethod??'cod')!=='cod'||due<=0||!['pending_confirmation','confirmed','preparing','out_for_delivery'].includes(order.status))return null;
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/cod-change-request`,{method:'POST',body:JSON.stringify({tenderedYer:Number(tendered)})});
    showToast(tt('store.codChange.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.codChange.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.codChange.title')}</b> — {tt('store.codChange.note')}</p>
    <p className="seller">{tt('store.codChange.due')}: <b>{yer(due)}</b>{order.codChangeYer!=null&&<> · {tt('store.codChange.change')}: <b>{yer(order.codChangeYer)}</b></>}</p>
    <div className="row">
      <input aria-label={tt('store.codChange.tendered')} inputMode="numeric" value={tendered} onChange={e=>setTendered(e.target.value.replace(/[^\d]/g,''))} placeholder={tt('store.codChange.tendered')}/>
      <button className="btn btn-ghost btn-sm" disabled={busy||Number(tendered)<due} onClick={()=>void send()}>{tt('store.codChange.send')}</button>
    </div>
  </div>);
}


/** الدفعة 173: رسالة هدية العميل وإخفاء الأسعار. */
function GiftMessagePanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[message,setMessage]=useState(order.giftMessage??'');
  const[hidePrices,setHidePrices]=useState(order.giftHidePrices??false);
  const[busy,setBusy]=useState(false);
  if(!['pending_confirmation','confirmed','preparing'].includes(order.status))return null;
  const send=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/gift-message`,{method:'POST',body:JSON.stringify(clear?{message:null,hidePrices:false}:{message:message.trim()||null,hidePrices})});
    showToast(tt('store.gift.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.gift.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.gift.title')}</b> — {tt('store.gift.note')}</p>
    <div className="row">
      <input aria-label={tt('store.gift.message')} maxLength={300} value={message} onChange={e=>setMessage(e.target.value)} placeholder={tt('store.gift.message')}/>
      <label><input type="checkbox" checked={hidePrices} onChange={e=>setHidePrices(e.target.checked)}/> {tt('store.gift.hidePrices')}</label>
      <button className="btn btn-ghost btn-sm" disabled={busy||(!message.trim()&&!hidePrices)} onClick={()=>void send()}>{tt('store.gift.send')}</button>
      {(order.giftMessage||order.giftHidePrices)&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send(true)}>{tt('store.gift.clear')}</button>}
    </div>
  </div>);
}


/** الدفعة 175: تفضيل العميل عند نفاد عنصر قبل التعبئة. */
function SubstitutionPreferencePanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[preference,setPreference]=useState(order.substitutionPreference??'contact_me');
  const[busy,setBusy]=useState(false);
  if(!['pending_confirmation','confirmed','preparing'].includes(order.status))return null;
  const send=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/substitution-preference`,{method:'POST',body:JSON.stringify({preference:clear?null:preference})});
    showToast(tt('store.substitution.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.substitution.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.substitution.title')}</b>{order.substitutionPreference?`: ${tt(`store.substitution.${order.substitutionPreference}`)}`:''} — {tt('store.substitution.note')}</p>
    <div className="row">
      <select aria-label={tt('store.substitution.title')} value={preference} onChange={e=>setPreference(e.target.value)}>
        {(['contact_me','replace_similar','remove_item'] as const).map(c=><option key={c} value={c}>{tt(`store.substitution.${c}`)}</option>)}
      </select>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.substitution.send')}</button>
      {order.substitutionPreference&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send(true)}>{tt('store.substitution.clear')}</button>}
    </div>
  </div>);
}


/** الدفعة 176: قناة تواصل العميل المفضلة للتوصيل. */
function ContactChannelPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[channel,setChannel]=useState(order.contactChannelPreference??'phone_call');
  const[busy,setBusy]=useState(false);
  if(!['pending_confirmation','confirmed','preparing','out_for_delivery'].includes(order.status))return null;
  const send=async(clear=false)=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/contact-channel`,{method:'POST',body:JSON.stringify({channel:clear?null:channel})});
    showToast(tt('store.contactChannel.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.contactChannel.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.contactChannel.title')}</b>{order.contactChannelPreference?`: ${tt(`store.contactChannel.${order.contactChannelPreference}`)}`:''} — {tt('store.contactChannel.note')}</p>
    <div className="row">
      <select aria-label={tt('store.contactChannel.title')} value={channel} onChange={e=>setChannel(e.target.value)}>
        {(['phone_call','whatsapp','sms','in_app_only'] as const).map(c=><option key={c} value={c}>{tt(`store.contactChannel.${c}`)}</option>)}
      </select>
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.contactChannel.send')}</button>
      {order.contactChannelPreference&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send(true)}>{tt('store.contactChannel.clear')}</button>}
    </div>
  </div>);
}


/** الدفعة 177: تقييم العميل للسائق بعد التسليم. */
function DriverRatingPanel({order,reload,showToast}:{order:Order;reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void}){
  const[rating,setRating]=useState(5);
  const[tags,setTags]=useState<string[]>([]);
  const[busy,setBusy]=useState(false);
  if(order.status!=='delivered')return null;
  const toggle=(t:string)=>setTags(prev=>prev.includes(t)?prev.filter(x=>x!==t):[...prev,t]);
  const send=async()=>{setBusy(true);try{
    await api(`customer/orders/${order.id}/driver-rating`,{method:'POST',body:JSON.stringify({rating,tags})});
    showToast(tt('store.driverRating.saved'));await reload();
  }catch(e){showToast(e instanceof Error?e.message:tt('store.driverRating.title'),true)}finally{setBusy(false)}};
  return(<div style={{marginTop:10}}>
    <p className="seller"><b>{tt('store.driverRating.title')}</b> — {tt('store.driverRating.note')}</p>
    <div className="row">
      <select aria-label={tt('store.driverRating.title')} value={rating} onChange={e=>setRating(Number(e.target.value))}>
        {[5,4,3,2,1].map(r=><option key={r} value={r}>{r}/5</option>)}
      </select>
      {(['punctual','polite','careful','clear_communication'] as const).map(t=>(
        <label key={t}><input type="checkbox" checked={tags.includes(t)} onChange={()=>toggle(t)}/> {tt(`store.driverRating.${t}`)}</label>
      ))}
      <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void send()}>{tt('store.driverRating.send')}</button>
    </div>
  </div>);
}

/** الدفعة 169: عرض تأخير تجهيز البائع المتوقع. */
function PreparationDelayPanel({order}:{order:Order}){
  if(!order.preparationDelays?.length)return null;
  return(<div style={{marginTop:10}}>
    {order.preparationDelays.map(d=><p className="seller" key={d.suborderNumber}><b>{tt('store.prepDelay.title')}:</b> {d.minutes} {tt('store.prepDelay.minutes')} — {tt(`store.prepDelay.${d.reasonCode}`)}</p>)}
  </div>);
}

function OrdersView({orders,reload,showToast,onCartUpdated,onGoCart}:{orders:Order[];reload:()=>Promise<void>;showToast:(m:string,e?:boolean)=>void;onCartUpdated:(cart:CartSummary)=>void;onGoCart:()=>void}){
  const[tracking,setTracking]=useState<Record<string,Tracking>>({});const[busy,setBusy]=useState('');
  const[reorderResults,setReorderResults]=useState<Record<string,ReorderResult>>({});
  const reorderKeys=useRef<Record<string,string>>({});
  const reorder=async(o:Order)=>{
    if(!window.confirm(tt('store.reorder.confirm',{v0:String(o.orderNumber)})))return;
    // مفتاح عدم تكرار واحد لمحاولة هذا الطلب: إعادة الإرسال بعد
    // فشل شبكة ترجع النتيجة الأصلية بلا كمية ثانية.
    if(!reorderKeys.current[o.id])reorderKeys.current[o.id]=`reorder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,10)}`;
    setBusy(o.id);
    try{
      const r=await api<{data:ReorderResult}>(`orders/${o.id}/reorder`,{method:'POST',body:JSON.stringify({idempotencyKey:reorderKeys.current[o.id]})});
      delete reorderKeys.current[o.id];
      setReorderResults(prev=>({...prev,[o.id]:r.data}));
      onCartUpdated(r.data.cart);
      showToast(tt('store.reorder.summary',{v0:String(r.data.summary.addedUnits),v1:String(r.data.summary.requestedUnits),v2:String(r.data.summary.addedLines),v3:String(r.data.summary.partialLines),v4:String(r.data.summary.skippedLines)}));
    }catch(e){showToast(e instanceof Error?e.message:tt('store.reorder.failed'),true)}
    finally{setBusy('')}
  };
  useEffect(()=>{void reload()},[reload]);
  const track=async(id:string)=>{setBusy(id);try{const r=await api<{data:Tracking}>(`orders/${id}/tracking`);setTracking(t=>({...t,[id]:r.data}))}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-track-it'),true)}finally{setBusy('')}};
  const cancel=async(o:Order)=>{const extra=o.paymentMethod==='manual_transfer'&&o.paymentStatus==='APPROVED'?tt('store.app.your-payment-is-approved-so-a'):'';if(!window.confirm(tt('store.app.cancel-order-the-reserved-stock-will',{v0:String(o.orderNumber),v1:String(extra)})))return;setBusy(o.id);
    try{await api(`orders/${o.id}/cancel`,{method:'POST',body:'{}'});showToast(tt('store.app.your-order-was-cancelled'));await reload()}catch(e){showToast(e instanceof Error?e.message:tt('store.content.could-not-withdraw-it'),true)}finally{setBusy('')}};
  if(orders.length===0)return<div className="state"><div className="big">📦</div><p>{tt('store.app.no-orders-yet-your-first-order')}</p></div>;
  return(<section style={{marginTop:24}}><h2>{tt('nav.store.orders')}</h2>{orders.map(o=>{const t=tracking[o.id];const step=trackingStepIndex(o.status);return(
    <article className="panel" key={o.id}>
      <div className="spread"><b className="order-num" style={{fontSize:'1.15rem'}}>{o.orderNumber}</b><span className="demo" style={{fontSize:'.85rem'}}>{ORDER_LABEL[o.status]}</span></div>
      <p className="seller">{dateTime(o.createdAt)} · {o.items.reduce((s,i)=>s+i.quantity,0)}{' '}{tt('store.app.item-s-total')}{' '}<b>{yer(o.totalYer)}</b>{o.discountYer>0&&tt('store.app.discount',{v0:String(yer(o.discountYer))})} · {PAYMENT_METHOD_LABEL[o.paymentMethod??'cod']}{o.paymentStatus?` — ${PAYMENT_STATUS_LABEL[o.paymentStatus]}`:''}</p>
      <p className="seller">{tt('store.app.delivery-fee-on-your-order-invoice')}{' '}<b>{o.deliveryFeeYer===0?tt('store.app.free'):yer(o.deliveryFeeYer)}</b>{o.deliveryFee&&(o.deliveryFee.explanationAr||o.deliveryFee.explanationEn)?` — ${dataText(o.deliveryFee.explanationAr, o.deliveryFee.explanationEn)}`:''}{o.deliveryFee?.freeThresholdYer!=null?tt('store.app.free-threshold',{v0:String(yer(o.deliveryFee.freeThresholdYer))}):''}{o.deliveryFee?.isDemo?tt('store.app.labelled-demo-rule'):''}</p>
      <ul>{o.items.map((i,idx)=><li key={idx}>{dataText(i.productNameAr, i.productNameEn) ||tt('store.app.product')}{dataText(i.variantNameAr, i.variantNameEn)?` — ${dataText(i.variantNameAr, i.variantNameEn)}`:''} × {i.quantity} = {yer(i.lineTotalYer)}</li>)}</ul>
      {o.status!=='cancelled'&&<div className="steps" aria-label={tt('store.app.order-status',{v0:String(ORDER_LABEL[o.status])})}>{TRACKING_STEPS.map((s,idx)=><div key={s} className={`step${idx<=step?' done':''}`}>{ORDER_LABEL[s]}</div>)}</div>}
      {o.paymentMethod==='manual_transfer'&&<PaymentPanel order={o} showToast={showToast} reloadOrders={reload}/>}
      <DeliveryWindowEditor order={o} reload={reload} showToast={showToast}/>
      <DeliveryNoteEditor order={o} reload={reload} showToast={showToast}/>
      <DeliveryRetryEditor order={o} reload={reload} showToast={showToast}/>
      <MeetingPointEditor order={o} reload={reload} showToast={showToast}/>
      <CustomerReadyPanel order={o} reload={reload} showToast={showToast}/>
      <WaitRequestPanel order={o} reload={reload} showToast={showToast}/>
      <AddressCorrectionPanel order={o} reload={reload} showToast={showToast}/>
      <ReceiptConditionPanel order={o} reload={reload} showToast={showToast}/>
      <CodChangePanel order={o} reload={reload} showToast={showToast}/>
      <GiftMessagePanel order={o} reload={reload} showToast={showToast}/>
      <SubstitutionPreferencePanel order={o} reload={reload} showToast={showToast}/>
      <ContactChannelPanel order={o} reload={reload} showToast={showToast}/>
      <DriverRatingPanel order={o} reload={reload} showToast={showToast}/>
      <PreparationDelayPanel order={o}/>
      <div className="row">
        <button className="btn btn-ghost btn-sm" disabled={busy===o.id} onClick={()=>void track(o.id)}>{t?tt('store.app.refresh-tracking'):tt('store.app.shipment-tracking-delivery-code')}</button>
        <button className="btn btn-sm" disabled={busy===o.id} onClick={()=>void reorder(o)}>{busy===o.id?tt('store.reorder.working'):tt('store.reorder.button')}</button>
        {canCancelOrder(o.status)&&<button className="btn btn-danger btn-sm" disabled={busy===o.id} onClick={()=>void cancel(o)}>{tt('store.security.cancel-request')}</button>}
      </div>
      {reorderResults[o.id]&&(()=>{const r=reorderResults[o.id];return(<div style={{marginTop:14}} role="status" aria-label={tt('store.reorder.resultTitle')}>
        <b>{tt('store.reorder.resultTitle')}</b>
        <p className="seller">{tt('store.reorder.summary',{v0:String(r.summary.addedUnits),v1:String(r.summary.requestedUnits),v2:String(r.summary.addedLines),v3:String(r.summary.partialLines),v4:String(r.summary.skippedLines)})}</p>
        {r.replayed&&<p className="seller">{tt('store.reorder.replayed')}</p>}
        <ul>{r.items.map((i,idx)=><li key={idx}>
          {dataText(i.productNameAr,i.productNameEn)||tt('store.app.product')}{dataText(i.variantNameAr,i.variantNameEn)?` — ${dataText(i.variantNameAr,i.variantNameEn)}`:''}
          {' · '}<b>{reorderStatusLabel(i.status)}</b>
          {' · '}{tt('store.reorder.quantities',{v0:String(i.addedQuantity),v1:String(i.requestedQuantity),v2:String(i.cartQuantityAfter)})}
          {i.reasons.length>0&&<span className="seller">{' — '}{i.reasons.map(reorderReasonLabel).join('؛ ')}</span>}
          {i.priceChanged&&i.currentUnitPriceYer!==null&&<span className="seller">{' — '}{tt('store.reorder.priceChanged',{v0:String(yer(i.previousUnitPriceYer)),v1:String(yer(i.currentUnitPriceYer))})}</span>}
          {!i.priceChanged&&i.currentUnitPriceYer!==null&&i.status!=='skipped'&&<span className="seller">{' — '}{tt('store.reorder.currentPrice',{v0:String(yer(i.currentUnitPriceYer))})}</span>}
          {i.sellerClosure&&<span className="seller">{' — '}{closureNoticeText(i.sellerClosure)}</span>}
        </li>)}</ul>
        <button className="btn btn-sm" onClick={onGoCart}>{tt('store.reorder.goToCart')}</button>
      </div>)})()}
      {t&&<div style={{marginTop:14}}>
        {t.paymentMethod==='manual_transfer'&&t.paymentStatus&&<p>{tt('store.app.payment-status')}{' '}<b>{PAYMENT_STATUS_LABEL[t.paymentStatus]}</b></p>}
        {t.shipment?<>
          <p>{tt('store.app.shipment-status')}{' '}<b>{SHIPMENT_LABEL[t.shipment.status]??t.shipment.status}</b>{t.shipment.driverDisplayName&&tt('store.app.courier',{v0:String(t.shipment.driverDisplayName)})}</p>
          {t.paymentMethod==='manual_transfer'
            ?<p>{tt('store.app.this-order-is-paid-by-approved')}{' '}<b>{tt('store.app.no-cash-amount-on-delivery')}</b>.</p>
            :<p>{tt('store.app.due-on-delivery')}{' '}<b>{yer(t.shipment.codOutstandingYer)}</b>{t.shipment.codCollectedYer>0&&tt('store.app.collected',{v0:String(yer(t.shipment.codCollectedYer))})}</p>}
          {t.shipment.arrivalEtaMinutes!=null&&<p><b>{tt('store.arrivalEta.title')}:</b> {tt('store.arrivalEta.minutes',{v0:String(t.shipment.arrivalEtaMinutes)})}</p>}
          {t.shipment.deliveryOtp&&<div className="otp-box"><div>{tt('store.app.your-private-delivery-code-give-it')}</div><div className="otp-code">{t.shipment.deliveryOtp}</div></div>}
        </>:<p className="seller">{t.paymentMethod==='manual_transfer'&&t.paymentStatus!=='APPROVED'?tt('store.app.no-shipment-assigned-yet-and-the'):tt('store.app.no-shipment-assigned-yet-your-delivery')}</p>}
      </div>}
    </article>)})}</section>);
}

/** لوحة دفع التحويل اليدوي للعميل: تعليمات لقطة، رفع إيصال، محاولات سابقة. */
function PaymentPanel({order,showToast,reloadOrders}:{order:Order;showToast:(m:string,e?:boolean)=>void;reloadOrders:()=>Promise<void>}){
  const[payment,setPayment]=useState<OrderPayment|null>(null);
  const[loadError,setLoadError]=useState('');
  const[accounts,setAccounts]=useState<TransferAccount[]>([]);
  const[file,setFile]=useState<File|null>(null);
  const[amount,setAmount]=useState(String(order.totalYer));
  const[senderName,setSenderName]=useState('');
  const[reference,setReference]=useState('');
  const[busy,setBusy]=useState(false);
  const load=useCallback(async()=>{setLoadError('');try{const r=await api<{data:OrderPayment}>(`orders/${order.id}/payment`);setPayment(r.data)}catch(e){setLoadError(e instanceof Error?e.message:tt('store.app.could-not-load-payment-status'))}},[order.id]);
  useEffect(()=>{void load()},[load]);
  useEffect(()=>{api<{data:TransferAccount[]}>('payment-methods/manual-transfer/accounts').then(r=>setAccounts(r.data)).catch(()=>setAccounts([]))},[]);
  const changeAccount=async(accountId:string)=>{setBusy(true);try{const r=await api<{data:OrderPayment}>(`orders/${order.id}/payment/account`,{method:'POST',body:JSON.stringify({transferAccountId:accountId})});setPayment(r.data);showToast(tt('store.app.your-order-s-transfer-account-was'))}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-change-the-account'),true)}finally{setBusy(false)}};
  const submitReceipt=async()=>{
    if(!file){showToast(tt('store.app.choose-the-receipt-image-first'),true);return}
    const invalid=validateReceiptFile(file);if(invalid){showToast(invalid,true);return}
    const declared=Number(amount);
    if(!Number.isInteger(declared)||declared<=0){showToast(tt('store.app.the-transferred-amount-must-be-a'),true);return}
    setBusy(true);
    try{
      const intent=await api<{data:{uploadUrl:string}}>(`orders/${order.id}/payment/receipt/upload-intent`,{method:'POST',body:JSON.stringify({declaredSizeBytes:file.size,declaredMimeType:file.type,declaredAmountYer:declared,...(senderName.trim()?{senderName:senderName.trim()}:{}),...(reference.trim()?{transferReference:reference.trim()}:{})})});
      const r=await fetch(`/api${intent.data.uploadUrl}`,{method:'PUT',headers:{'content-type':file.type},body:file});
      const b=await r.json().catch(()=>({}));
      if(!r.ok)throw new Error(apiErrorMessage(b,tt('store.app.could-not-upload-the-receipt')));
      setPayment((b as {data:{payment:OrderPayment}}).data.payment);
      setFile(null);setReference('');
      showToast(tt('store.app.your-receipt-was-received-pending-admin'));
      void reloadOrders();
    }catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-upload-the-receipt'),true);void load()}
    finally{setBusy(false)}};
  if(loadError)return<div className="coupon-banner" role="alert">⚠️ {loadError} <button className="btn btn-ghost btn-sm" onClick={()=>void load()}>{tt('store.app.try-again')}</button></div>;
  if(!payment)return<p className="seller">{tt('store.app.loading-manual-transfer-payment-status')}</p>;
  const ins=payment.instructions;
  const canChangeAccount=(payment.status==='PENDING_PAYMENT'||payment.status==='REJECTED')&&accounts.length>1;
  return(<section aria-label={tt('store.app.manual-transfer-payment')} style={{border:'1px solid var(--line,#ddd)',borderRadius:12,padding:14,margin:'14px 0'}}>
    <div className="spread"><b>{tt('store.app.manual-transfer-payment-2')}</b><span className="demo" style={{fontSize:'.85rem'}}>{PAYMENT_STATUS_LABEL[payment.status]}</span></div>
    <p>{paymentStatusHint(payment.status)}</p>
    <p>{tt('store.app.exact-amount-required')}{' '}<b>{yer(payment.amountYer)}</b>{' '}{tt('store.app.payment-deadline')}{' '}<b>{dateTime(payment.expiresAt)}</b>{' '}{tt('store.app.attempts-submitted')}{' '}{payment.attemptsUsed}{' '}{tt('store.notifications.from')}{' '}{payment.maxAttempts}</p>
    {payment.declaredAmountYer!==null&&<p>{tt('store.app.declared-amount-on-the-latest-receipt')}{' '}<b>{yer(payment.declaredAmountYer)}</b>{payment.amountMatches===false&&<span className="stock-out">{' '}{tt('store.app.does-not-match-the-required-amount')}</span>}</p>}
    {payment.rejectionReason&&payment.status==='REJECTED'&&<p className="stock-low">{tt('store.app.admin-rejection-reason')}{' '}{payment.rejectionReason}</p>}
    {payment.status==='REFUND_PENDING'&&<p>{tt('store.app.a-refund-is-due-of')}{' '}<b>{yer(payment.amountYer)}</b>{payment.refundReason?` — ${payment.refundReason}`:''}</p>}
    {payment.status==='REFUNDED'&&<p>{tt('store.app.refunded-amount')}{' '}<b>{yer(payment.amountYer)}</b>{payment.refundReference?<>{' '}{tt('store.afterSales.with-reference')}{' '}<b dir="ltr">{payment.refundReference}</b></>:''}{payment.refundedAt?tt('store.afterSales.on',{v0:String(dateTime(payment.refundedAt))}):''}.</p>}
    <div className="coupon-banner" role="status">
      {ins.isDemo&&<p><b>{tt('store.app.labelled-demo-account-for-testing-only')}</b></p>}
      <p>{tt('store.app.transfer-to')}{' '}<b>{dataText(ins.providerNameAr, ins.providerNameEn)}</b>{' '}{tt('store.app.in-the-name-of')}{' '}{ins.accountHolderName}{' '}{tt('store.app.number')}{' '}<b dir="ltr">{ins.accountNumberDisplay}</b></p>
      <p>{dataText(ins.instructionsAr, ins.instructionsEn)}</p>
      <p className="seller">{tt('store.app.this-is-a-snapshot-of-the')}</p>
    </div>
    {canChangeAccount&&<label className="field">{tt('store.app.change-the-transfer-account-before-submitting')}<select disabled={busy} value={ins.accountId??''} onChange={e=>void changeAccount(e.target.value)}>{accounts.map(a=><option key={a.id} value={a.id}>{dataText(a.providerNameAr, a.providerNameEn)} — {a.accountHolderName}{a.isDemo?tt('store.content.demo'):''}</option>)}</select></label>}
    {payment.receipts.length>0&&<div><b>{tt('store.app.your-submitted-receipts')}</b>{payment.receipts.map(r=><div key={r.id} className="line">
      <div>{tt('store.app.attempt')}{' '}{r.attemptNumber} · {RECEIPT_STATUS_LABEL[r.status]??r.status} · {yer(r.declaredAmountYer)}{r.transferReference?<>{' '}{tt('store.app.reference')}{' '}<span dir="ltr">{r.transferReference}</span></>:''}
        <div className="seller">{r.uploadedAt?dateTime(r.uploadedAt):dateTime(r.createdAt)}{r.rejectionReason?tt('store.app.rejection-reason',{v0:String(r.rejectionReason)}):''}</div></div>
      {r.url&&<a href={receiptSrc(r.url)} target="_blank" rel="noreferrer"><img src={receiptSrc(r.url)} alt={tt('store.app.receipt-for-attempt-open-the-full',{v0:String(r.attemptNumber)})} width={72} height={72} loading="lazy" decoding="async" style={{width:72,height:72,objectFit:'cover',borderRadius:10}}/></a>}
    </div>)}</div>}
    {payment.canSubmitReceipt?<form onSubmit={e=>{e.preventDefault();void submitReceipt()}} style={{marginTop:12}}>
      <b>{payment.status==='REJECTED'?tt('store.app.resubmit-a-new-receipt'):tt('store.app.upload-transfer-receipt')}</b>
      <p className="seller">{tt('store.app.a-jpeg-png-or-webp-image')}</p>
      <div className="form-grid">
        <label className="field">{tt('store.app.receipt-image')}<input type="file" accept="image/jpeg,image/png,image/webp" required onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
        <label className="field">{tt('store.app.transferred-amount-yer')}<input dir="ltr" inputMode="numeric" type="number" min="1" step="1" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
        <label className="field">{tt('store.app.sender-name-optional')}<input value={senderName} onChange={e=>setSenderName(e.target.value)}/></label>
        <label className="field">{tt('store.app.transfer-reference-optional')}<input dir="ltr" value={reference} onChange={e=>setReference(e.target.value)} placeholder={tt('store.app.transfer-transaction-number')}/></label>
      </div>
      <button className="btn btn-gold" type="submit" disabled={busy||!file}>{busy?tt('store.app.uploading-and-checking-the-receipt'):tt('store.app.submit-the-receipt-for-admin-review')}</button>
    </form>
    :<div className="row"><button className="btn btn-ghost btn-sm" onClick={()=>void load()}>{tt('store.app.refresh-payment-status')}</button></div>}
  </section>);
}

function AddressesView({addresses,reload,user,showToast}:{addresses:Address[];reload:()=>Promise<void>;user:User;showToast:(m:string,e?:boolean)=>void}){
  const[governorates,setGovernorates]=useState<Governorate[]>([]);const[categories,setCategories]=useState<Category[]>([]);const[districts,setDistricts]=useState<District[]>([]);const[neighborhoods,setNeighborhoods]=useState<Neighborhood[]>([]);
  const[form,setForm]=useState({label:'',recipientName:user.nameAr??'',phone:user.phone,governorateCode:'sanaa-city',districtCode:'',neighborhood:'',neighborhoodId:'',street:'',landmark:'',notes:'',isDefault:false,deliveryZoneId:''});const[zones,setZones]=useState<{id:string;nameAr:string; nameEn?: string | null;isDemo:boolean}[]>([]);
  const[busy,setBusy]=useState(false);const[duplicateLabels,setDuplicateLabels]=useState<Record<string,string>>({});
  useEffect(()=>{void reload();api<{data:Governorate[]}>('regions/governorates').then(r=>setGovernorates(r.data)).catch(()=>undefined);api<{data:Category[]}>('catalog/categories').then(r=>setCategories(r.data)).catch(()=>undefined)},[reload]);
  useEffect(()=>{api<{data:{id:string;nameAr:string; nameEn?: string | null;isDemo:boolean}[]}>(`regions/delivery-zones?governorate=${form.governorateCode}`).then(r=>setZones(r.data)).catch(()=>setZones([]))},[form.governorateCode]);
  useEffect(()=>{api<{data:District[]}>(`regions/governorates/${form.governorateCode}/districts`).then(r=>{setDistricts(r.data);setForm(f=>({...f,districtCode:r.data.some(d=>d.code===f.districtCode)?f.districtCode:(r.data[0]?.code??''),neighborhoodId:''}))}).catch(()=>setDistricts([]))},[form.governorateCode]);
  useEffect(()=>{if(!form.districtCode){setNeighborhoods([]);return}api<{data:Neighborhood[]}>(`regions/governorates/${form.governorateCode}/districts/${form.districtCode}/neighborhoods`).then(r=>setNeighborhoods(r.data)).catch(()=>setNeighborhoods([]))},[form.governorateCode,form.districtCode]);
  const govName=(code:string)=>dataText(governorates.find(g=>g.code===code)?.nameAr, governorates.find(g=>g.code===code)?.nameEn) ||code;
  const submit=async()=>{setBusy(true);try{await api('customer/addresses',{method:'POST',body:JSON.stringify({...form,deliveryZoneId:form.deliveryZoneId||undefined,label:form.label||undefined,neighborhood:form.neighborhood||undefined,neighborhoodId:form.neighborhoodId||undefined,landmark:form.landmark||undefined,notes:form.notes||undefined})});showToast(tt('store.app.your-address-was-saved'));await reload()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-save-the-address'),true)}finally{setBusy(false)}};
  const act=async(path:string,method:string,msg:string)=>{setBusy(true);try{await api(path,{method,body:method==='DELETE'?undefined:'{}'});showToast(msg);await reload()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-complete-the-action'),true)}finally{setBusy(false)}};
  const duplicate=async(a:Address)=>{const label=(duplicateLabels[a.id]??'').trim();if(!label){showToast(tt('store.addresses.duplicateLabelRequired'),true);return}if(!window.confirm(tt('store.addresses.duplicateConfirm')))return;setBusy(true);try{await api(`customer/addresses/${a.id}/duplicate`,{method:'POST',body:JSON.stringify({label})});showToast(tt('store.addresses.duplicatedDone'));setDuplicateLabels({...duplicateLabels,[a.id]:''});await reload()}catch(e){showToast(e instanceof Error?e.message:tt('store.app.could-not-complete-the-action'),true)}finally{setBusy(false)}};
  return(<section style={{marginTop:24}}><h2>{tt('store.app.my-saved-addresses')}</h2>
{addresses.length>0&&<div className="row" style={{marginBottom:12}}><button className="btn btn-danger btn-sm" disabled={busy} title={tt('store.addresses.deleteAllNote')} onClick={()=>{if(window.confirm(tt('store.addresses.deleteAllConfirm')))void act('customer/addresses','DELETE',tt('store.addresses.deletedAll'))}}>{tt('store.addresses.deleteAll')}</button><span className="seller">{tt('store.addresses.deleteAllNote')}</span></div>}
    {addresses.length===0?<div className="state"><div className="big">📍</div><p>{tt('store.app.no-addresses-yet-add-your-address')}</p></div>
    :addresses.map(a=><article className="panel" key={a.id}><div className="spread"><b>{a.label??a.recipientName}{a.isDefault&&tt('store.app.default-2')}</b><span dir="ltr">{a.phone}</span></div>
      <p>{govName(a.governorateCode)} — {a.street}{a.neighborhood?tt('store.app.text',{v0:String(a.neighborhood)}):''}{a.landmark?tt('store.app.near',{v0:String(a.landmark)}):''}</p>
      <div className="row">{!a.isDefault&&<button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>void act(`customer/addresses/${a.id}/default`,'POST',tt('store.app.this-is-now-your-default-address'))}>{tt('store.app.make-it-default')}</button>}
      <input aria-label={tt('store.addresses.duplicateLabel')} placeholder={tt('store.addresses.duplicateLabel')} value={duplicateLabels[a.id]??''} onChange={e=>setDuplicateLabels({...duplicateLabels,[a.id]:e.target.value})}/>
      <button className="btn btn-ghost btn-sm" disabled={busy} title={tt('store.addresses.duplicateNote')} onClick={()=>void duplicate(a)}>{tt('store.addresses.duplicate')}</button>
      <button className="btn btn-danger btn-sm" disabled={busy} onClick={()=>{if(window.confirm(tt('store.app.delete-this-address')))void act(`customer/addresses/${a.id}`,'DELETE',tt('store.app.address-deleted'))}}>{tt('store.app.delete')}</button></div></article>)}
    <form className="panel" onSubmit={e=>{e.preventDefault();void submit()}}><h2>{tt('store.app.add-an-address')}</h2>
      <p className="seller">{tt('store.app.the-pilot-currently-covers-sample-districts')}</p>
      <div className="form-grid">
        <label className="field">{tt('store.app.address-name-home-work')}<input value={form.label} onChange={e=>setForm({...form,label:e.target.value})}/></label>
        <label className="field">{tt('store.app.recipient-name')}<input required value={form.recipientName} onChange={e=>setForm({...form,recipientName:e.target.value})}/></label>
        <label className="field">{tt('store.app.recipient-phone')}<input required dir="ltr" inputMode="tel" value={form.phone} onChange={e=>setForm({...form,phone:e.target.value})}/></label>
        <label className="field">{tt('store.app.governorate')}<select value={form.governorateCode} onChange={e=>setForm({...form,governorateCode:e.target.value})}>{governorates.map(g=><option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}</select></label>
        <label className="field">{tt('store.app.district')}{districts.length===0?<span className="stock-low">{tt('store.app.no-sample-districts-for-this-governorate')}</span>:<select required value={form.districtCode} onChange={e=>setForm({...form,districtCode:e.target.value,neighborhoodId:''})}>{districts.map(d=><option key={d.code} value={d.code}>{dataText(d.nameAr, d.nameEn)}{d.isSample?tt('store.app.sample'):''}</option>)}</select>}</label>
        <label className="field">{tt('store.app.delivery-zone-optional')}<select value={form.deliveryZoneId} onChange={e=>setForm({...form,deliveryZoneId:e.target.value})}><option value="">{tt('store.app.determined-automatically-from-the-district')}</option>{zones.map(z=><option key={z.id} value={z.id}>{dataText(z.nameAr, z.nameEn)}{z.isDemo?tt('store.app.demo-3'):''}</option>)}</select></label>
        <label className="field">{tt('store.app.reference-neighborhood-optional')}<select value={form.neighborhoodId} disabled={!form.districtCode} onChange={e=>setForm({...form,neighborhoodId:e.target.value})}><option value="">{neighborhoods.length?tt('store.app.no-reference-neighborhood'):tt('store.app.no-reference-neighborhoods-for-this-district')}</option>{neighborhoods.map(n=><option key={n.id} value={n.id}>{dataText(n.nameAr, n.nameEn)}{n.isSample?tt('store.app.sample'):''}</option>)}</select></label>
        <label className="field">{tt('store.app.neighborhood-free-text-if-no-reference')}<input value={form.neighborhood} onChange={e=>setForm({...form,neighborhood:e.target.value})}/></label>
        <label className="field">{tt('store.app.street')}<input required value={form.street} onChange={e=>setForm({...form,street:e.target.value})}/></label>
        <label className="field">{tt('store.app.landmark')}<input value={form.landmark} onChange={e=>setForm({...form,landmark:e.target.value})} placeholder={tt('store.app.near-a-mosque-school')}/></label>
      </div>
      <label className="row" style={{marginBottom:14}}><input type="checkbox" checked={form.isDefault} onChange={e=>setForm({...form,isDefault:e.target.checked})}/>{' '}{tt('store.app.make-it-my-default-address')}</label>
      <button className="btn" disabled={busy||districts.length===0} type="submit">{busy?tt('common.saving'):tt('store.app.save-address')}</button>
    </form></section>);
}

function SellerApplicationView({user,showToast}:{user:User;showToast:(m:string,e?:boolean)=>void}){
  const[app,setApp]=useState<SellerApplication|null|undefined>(undefined);
  const[loadError,setLoadError]=useState('');
  const[governorates,setGovernorates]=useState<Governorate[]>([]);const[categories,setCategories]=useState<Category[]>([]);
  const[districts,setDistricts]=useState<District[]>([]);const[neighborhoods,setNeighborhoods]=useState<Neighborhood[]>([]);
  const[districtsLoading,setDistrictsLoading]=useState(false);
  const[form,setForm]=useState<SellerApplicationForm>({storeNameAr:'',storeNameEn:'',slug:'',governorateCode:'',districtCode:'',contactName:user.nameAr??'',contactPhone:user.phone,descriptionAr:'',categoryId:''});
  const[busy,setBusy]=useState(false);const[formError,setFormError]=useState('');
  const prefilled=useRef('');
  const load=useCallback(async()=>{setLoadError('');try{const r=await api<{data:SellerApplication|null}>('seller-applications/me');setApp(r.data)}catch(e){setLoadError(e instanceof Error?e.message:tt('store.app.could-not-load-your-application-status'))}},[]);
  useEffect(()=>{void load();api<{data:Governorate[]}>('regions/governorates').then(r=>setGovernorates(r.data)).catch(()=>undefined);api<{data:Category[]}>('catalog/categories').then(r=>setCategories(r.data)).catch(()=>undefined)},[load]);
  const showForm=app!==undefined&&canApplyAsSeller(app?.status);
  const districtGov=showForm?form.governorateCode:(app?.governorateCode??'');
  useEffect(()=>{if(!districtGov){setDistricts([]);return}let live=true;setDistrictsLoading(true);
    api<{data:District[]}>(`regions/governorates/${encodeURIComponent(districtGov)}/districts`)
      .then(r=>{if(live){setDistricts(r.data);if(showForm)setForm(f=>({...f,districtCode:r.data.some(d=>d.code===f.districtCode)?f.districtCode:''}))}})
      .catch(()=>{if(live)setDistricts([])}).finally(()=>{if(live)setDistrictsLoading(false)});
    return()=>{live=false};},[districtGov,showForm]);
  useEffect(()=>{if(!form.governorateCode||!form.districtCode){setNeighborhoods([]);return}let live=true;api<{data:Neighborhood[]}>(`regions/governorates/${encodeURIComponent(form.governorateCode)}/districts/${encodeURIComponent(form.districtCode)}/neighborhoods`).then(r=>{if(live)setNeighborhoods(r.data)}).catch(()=>{if(live)setNeighborhoods([])});return()=>{live=false}},[form.governorateCode,form.districtCode]);
  useEffect(()=>{if(app?.status==='rejected'&&prefilled.current!==app.id){prefilled.current=app.id;
    setForm({storeNameAr:app.storeNameAr,storeNameEn:app.storeNameEn??'',slug:app.slug,governorateCode:app.governorateCode,districtCode:app.districtCode,neighborhoodId:app.neighborhoodId??'',contactName:app.contactName??'',contactPhone:app.contactPhone,descriptionAr:app.descriptionAr??'',categoryId:app.categoryId??''})}},[app]);
  const govName=(code:string)=>dataText(governorates.find(g=>g.code===code)?.nameAr, governorates.find(g=>g.code===code)?.nameEn) ||code;
  const districtName=(code:string)=>dataText(districts.find(d=>d.code===code)?.nameAr, districts.find(d=>d.code===code)?.nameEn) ||code;
  const slugInvalid=form.slug.trim()!==''&&!isValidSellerSlug(form.slug);
  const phoneInvalid=form.contactPhone.trim()!==''&&!isValidYemeniPhone(form.contactPhone);
  const noDistricts=showForm&&form.governorateCode!==''&&!districtsLoading&&districts.length===0;
  const submit=async()=>{
    if(!form.storeNameAr.trim()){setFormError(tt('store.app.store-name-in-arabic-is-required'));return}
    if(!isValidSellerSlug(form.slug)){setFormError(tt('store.app.store-link-must-be-lowercase-english'));return}
    if(!form.governorateCode){setFormError(tt('store.app.choose-your-store-s-governorate'));return}
    if(noDistricts){setFormError(tt('store.app.districts-for-this-governorate-are-not'));return}
    if(!form.districtCode){setFormError(tt('store.app.choose-your-store-s-district'));return}
    if(!form.categoryId){setFormError(tt('store.app.choose-your-store-s-main-category'));return}
    if(!isValidYemeniPhone(form.contactPhone)){setFormError(tt('store.app.contact-phone-must-be-a-valid'));return}
    setBusy(true);setFormError('');
    try{const r=await api<{data:SellerApplication}>('seller-applications',{method:'POST',body:JSON.stringify(buildSellerApplicationBody(form))});
      setApp(r.data);showToast(tt('store.app.seller-join-request-sent-its-review'))}
    catch(e){const m=e instanceof Error?e.message:tt('store.app.could-not-send-the-application-try');setFormError(m);showToast(m,true)}
    finally{setBusy(false)}};
  return(<section style={{marginTop:24,maxWidth:820,marginInline:'auto'}}>
    <h2>{tt('store.app.join-as-a-seller-on-yemen')}</h2>
    <p className="seller">{tt('store.app.apply-to-open-your-store-with')}</p>
    {app===undefined&&!loadError&&<div className="state"><div className="big">🏪</div><p>{tt('store.app.loading-your-application-status')}</p></div>}
    {app===undefined&&loadError&&<div className="state" role="alert"><div className="big">⚠️</div><p>{loadError}</p><button className="btn" onClick={()=>void load()}>{tt('store.app.try-again')}</button></div>}
    {app&&<article className="panel">
      <div className="spread"><b>{dataText(app.storeNameAr, app.storeNameEn)}{app.storeNameEn&&getCurrentLanguage()!=='en'&&<span className="seller"> — {app.storeNameEn}</span>}</b><span className="demo" style={{fontSize:'.85rem'}}>{SELLER_APPLICATION_LABEL[app.status]}</span></div>
      <p className="seller">{tt('store.app.your-store-link')}{' '}<b dir="ltr">{app.slug}</b> · {govName(app.governorateCode)} — {districtName(app.districtCode)}{' '}{tt('store.app.application-submitted')}{' '}{dateTime(app.createdAt)}</p>
      {app.status==='pending'&&<p>{tt('store.app.your-application-is-with-admin-for')}</p>}
      {app.status==='approved'&&<><p>{tt('store.app.congratulations-your-store-was-accepted-enter')}</p>
        <a className="btn btn-gold" href="http://localhost:3003">{tt('store.app.open-the-seller-portal')}</a></>}
      {(app.status==='rejected'||app.status==='suspended')&&dataText(app.decisionReasonAr, app.decisionReasonEn)&&<p className="stock-low">{tt('store.app.reason-for')}{' '}{app.status==='rejected'?tt('store.app.rejection'):tt('store.app.suspension')}: {dataText(app.decisionReasonAr, app.decisionReasonEn)}</p>}
      {app.status==='suspended'&&<p className="seller">{tt('store.app.your-store-is-currently-suspended-and')}</p>}
      {app.audit&&app.audit.length>0&&<div style={{marginTop:12}}><b>{tt('store.app.application-history')}</b>{app.audit.map((a,i)=><p key={i} className="seller" style={{margin:'4px 0'}}>{SELLER_APPLICATION_LABEL[a.toStatus as SellerApplicationStatus]??a.toStatus} · {dateTime(a.at)}{a.reasonAr?` — ${a.reasonAr}`:''}</p>)}</div>}
    </article>}
    {showForm&&<form className="panel" onSubmit={e=>{e.preventDefault();void submit()}}>
      <h2>{app?.status==='rejected'?tt('store.app.reapply-after-editing-your-application'):tt('store.app.store-opening-application')}</h2>
      <div className="form-grid">
        <label className="field">{tt('store.app.store-name-in-arabic')}<input required value={form.storeNameAr} onChange={e=>setForm({...form,storeNameAr:e.target.value})} placeholder={tt('store.app.example-natural-sanaa-honey')}/></label>
        <label className="field">{tt('store.app.store-name-in-english-optional')}<input value={form.storeNameEn} onChange={e=>setForm({...form,storeNameEn:e.target.value})} placeholder="Sanaa Honey"/></label>
        <label className="field">{tt('store.app.store-link')}<input required dir="ltr" value={form.slug} onChange={e=>setForm({...form,slug:e.target.value})} placeholder="sanaa-honey" aria-invalid={slugInvalid}/>
          <span className={slugInvalid?'stock-out':'seller'}>{slugInvalid?tt('store.app.lowercase-english-letters-numbers-and-single'):tt('store.app.lowercase-english-letters-numbers-and-hyphens')}</span></label>
        <label className="field">{tt('store.app.contact-phone')}<input required dir="ltr" inputMode="tel" autoComplete="tel" value={form.contactPhone} onChange={e=>setForm({...form,contactPhone:e.target.value})} placeholder="771234567" aria-invalid={phoneInvalid}/>
          {phoneInvalid&&<span className="stock-out">{tt('store.app.a-9-digit-yemeni-mobile-number')}</span>}</label>
        <label className="field">{tt('store.app.governorate-2')}<select required value={form.governorateCode} onChange={e=>setForm({...form,governorateCode:e.target.value,districtCode:'',neighborhoodId:''})}>
          <option value="">{tt('store.app.choose-the-governorate')}</option>{governorates.map(g=><option key={g.code} value={g.code}>{dataText(g.nameAr, g.nameEn)}</option>)}</select></label>
        <label className="field">{tt('store.app.district-2')}{noDistricts?<span className="stock-low">{tt('store.app.districts-for-this-governorate-are-not-2')}</span>
          :<select required disabled={!form.governorateCode||districtsLoading} value={form.districtCode} onChange={e=>setForm({...form,districtCode:e.target.value,neighborhoodId:''})}>
            <option value="">{!form.governorateCode?tt('store.app.choose-the-governorate-first'):districtsLoading?tt('store.app.loading-districts'):tt('store.app.choose-the-district')}</option>
            {districts.map(d=><option key={d.code} value={d.code}>{dataText(d.nameAr, d.nameEn)}{d.isSample?tt('store.app.sample'):''}</option>)}</select>}</label>
        <label className="field">{tt('store.app.store-neighborhood-optional')}<select disabled={!form.districtCode} value={form.neighborhoodId??''} onChange={e=>setForm({...form,neighborhoodId:e.target.value})}>
          <option value="">{neighborhoods.length?tt('store.app.no-reference-neighborhood'):tt('store.app.no-reference-neighborhoods-for-this-district')}</option>
          {neighborhoods.map(n=><option key={n.id} value={n.id}>{dataText(n.nameAr, n.nameEn)}{n.isSample?tt('store.app.sample'):''}</option>)}</select></label>
        <label className="field">{tt('store.app.main-store-category')}<select required value={form.categoryId} onChange={e=>setForm({...form,categoryId:e.target.value})}>
          <option value="">{tt('store.app.choose-the-category')}</option>{categories.map(c=><option key={c.id} value={c.id}>{dataText(c.nameAr, c.nameEn)}</option>)}</select></label>
        <label className="field">{tt('store.app.contact-person-name-optional')}<input value={form.contactName} onChange={e=>setForm({...form,contactName:e.target.value})}/></label>
      </div>
      <label className="field">{tt('store.app.store-description-optional')}<textarea rows={3} value={form.descriptionAr} onChange={e=>setForm({...form,descriptionAr:e.target.value})} placeholder={tt('store.app.what-do-you-sell-what-makes')}/></label>
      {formError&&<p className="stock-out" role="alert">⚠️ {formError}</p>}
      <button className="btn btn-gold" type="submit" disabled={busy||noDistricts}>{busy?tt('store.app.sending-your-application'):tt('store.app.send-the-seller-join-application')}</button>
    </form>}
  </section>);
}
