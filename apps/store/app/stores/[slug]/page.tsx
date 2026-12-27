import type{Metadata}from'next';
import { dataTextFor } from '@/lib/i18n';
import{notFound}from'next/navigation';
import{closureNoticeText,minPriceYer,productImageSrc,productPath,ratingLabel,stockLabel,yer,type Category,type Product,type Storefront}from'@/lib/logic';
import { serverT } from '../../server-language';
import FollowStoreButton from './follow-button';
export const dynamic='force-dynamic';
const API=process.env.API_BASE_URL??'http://localhost:3000';
const ORIGIN=process.env.NEXT_PUBLIC_STORE_ORIGIN??'http://localhost:3002';
async function fetchJson<T>(path:string):Promise<T|null>{
  try{const r=await fetch(`${API}/${path}`,{cache:'no-store'});if(!r.ok)return null;return await r.json() as T}catch{return null}
}
async function load(slug:string){
  const store=await fetchJson<{data:Storefront}>(`catalog/sellers/${encodeURIComponent(slug)}`);
  if(!store)return null;
  const[products,categories,announcement]=await Promise.all([
    fetchJson<{data:Product[];meta:{total:number}}>(`catalog/products?sellerId=${encodeURIComponent(store.data.seller.id)}&pageSize=50&sort=rating_desc`),
    fetchJson<{data:Category[]}>('catalog/categories'),
    fetchJson<{data:{announcement:{titleAr:string;titleEn:string|null;bodyAr:string;bodyEn:string|null}|null}}>(`catalog/sellers/${encodeURIComponent(store.data.seller.id)}/announcement`)]);
  return{store:store.data,products:products?.data??[],categories:categories?.data??[],announcement:announcement?.data.announcement??null};
}
export async function generateMetadata({params}:{params:Promise<{slug:string}>}):Promise<Metadata>{
  const{slug}=await params;const{lang,t}=await serverT();const loaded=await load(slug);
  if(!loaded)return{title:t('store.storePage.store-not-found')};
  const{seller}=loaded.store;
  const title=`${dataTextFor(lang, seller.nameAr, seller.nameEn)} — ${dataTextFor(lang, seller.cityAr, seller.cityEn)}`;
  const description=t('store.storePage.published-product-s-cash-on-delivery',{v0:String(dataTextFor(lang, seller.descriptionAr, seller.descriptionEn) ||t('store.storePage.shop-products-in',{v0:String(dataTextFor(lang, seller.nameAr, seller.nameEn)),v1:String(dataTextFor(lang, seller.cityAr, seller.cityEn))})),v1:String(loaded.store.productCount)});
  const url=`${ORIGIN}/stores/${encodeURIComponent(seller.slug??seller.id)}`;
  return{title,description,alternates:{canonical:url},
    openGraph:{title,description,locale:lang==='en'?'en_US':'ar_YE',type:'website',url},
    twitter:{card:'summary',title,description}};
}
export default async function StorePage({params}:{params:Promise<{slug:string}>}){
  const{slug}=await params;const{lang,t}=await serverT();const loaded=await load(slug);
  if(!loaded)notFound();
  const{store,products,categories,announcement}=loaded;const{seller}=store;
  const shareText=`${dataTextFor(lang, seller.nameAr, seller.nameEn)} — ${dataTextFor(lang, seller.cityAr, seller.cityEn)}\n${ORIGIN}/stores/${encodeURIComponent(seller.slug??seller.id)}`;
  return(<main id="main" className="wrap">
    <header className="topbar" style={{borderRadius:'0 0 22px 22px'}}><div className="topbar-in" style={{paddingInline:18}}>
      <a className="brand" href="/"><span className="brand-mark" aria-hidden>{t('store.category.y')}</span><span>{t('app.store')}<small>{t('store.category.sanaa-first-cash-on-delivery')}</small></span></a>
    </div></header>
    <section className="hero">
      {seller.isDemo&&<span className="demo">{t('store.storePage.demo-store-before-the-real-launch')}</span>}
      <h1>{dataTextFor(lang, seller.nameAr, seller.nameEn)}</h1>
      <p>{dataTextFor(lang, seller.descriptionAr, seller.descriptionEn) ||t('store.storePage.local-seller-in-published-products-with',{v0:String(dataTextFor(lang, seller.cityAr, seller.cityEn))})}</p>
      {seller.closure&&<p className="stock-low" role="status" style={{fontWeight:800}}>⏸️ {closureNoticeText(seller.closure,lang)}</p>}
      {announcement&&<div className="coupon-banner" role="status"><b>{t('store.announcement.title')}: {dataTextFor(lang, announcement.titleAr, announcement.titleEn)}</b><p>{dataTextFor(lang, announcement.bodyAr, announcement.bodyEn)}</p></div>}
      <div className="perks">
        <span>📍 {dataTextFor(lang, seller.cityAr, seller.cityEn)}</span>
        <span>🛍️ {store.productCount}{' '}{t('store.storePage.published-product-s')}</span>
        <span>★ {ratingLabel(store.ratingAverage,store.ratingCount,lang)}</span>
        <span>👥 {t('store.storeFollows.followerCount',{v0:String(store.followerCount??0)})}</span>
        {store.categoryIds.map(id=>{const c=categories.find(x=>x.id===id);return c?<span key={id}>{dataTextFor(lang, c.nameAr, c.nameEn)}</span>:null})}
      </div>
      <div className="row" style={{marginTop:16}}>
        <a className="btn btn-gold" href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer">{t('store.storePage.share-the-store-on-whatsapp')}</a>
        <a className="btn btn-ghost" href="/">{t('store.app.all-products')}</a>
        <FollowStoreButton sellerId={seller.id} initialFollowerCount={store.followerCount??0}/>
      </div>
    </section>
    {products.length===0
      ?<div className="state"><div className="big">🧺</div><p>{t('store.storePage.no-published-products-in-this-store')}</p></div>
      :<div className="grid">{products.map(p=>{const price=minPriceYer(p);return(
        <article className="card" key={p.id}>
          <a href={productPath(p)} aria-label={dataTextFor(lang, p.nameAr, p.nameEn)}><div className="thumb" aria-hidden="true">{p.images[0]&&productImageSrc(p.images[0],'thumb')?<img src={productImageSrc(p.images[0],'thumb')} alt="" width={480} height={360} loading="lazy" decoding="async" style={{width:'100%',height:'100%',objectFit:'cover',borderRadius:14}}/>:'🛍️'}</div></a>
          {p.isDemo&&<span className="demo">{t('store.category.demo-product')}</span>}
          <h3><a href={productPath(p)}>{dataTextFor(lang, p.nameAr, p.nameEn)}</a></h3>
          <span className="price">{price!==null?yer(price,lang):t('store.category.unavailable')}</span>
          {p.sellerClosure&&<span className="stock-low" role="status">⏸️ {closureNoticeText(p.sellerClosure,lang)}</span>}
          <span className={price===null?'stock-out':'stock-ok'}>{stockLabel(p,lang)}</span>
          <span className="seller">{(p.ratingCount??0)>0?t('store.app.verified-reviews',{v0:String(p.ratingAverage?.toFixed(1)),v1:String(p.ratingCount)}):t('store.app.no-reviews-yet')}</span>
        </article>)})}</div>}
    <footer className="footer"><div className="wrap">{t('store.category.yemen-market-sanaa-pilot-launch')}</div></footer>
  </main>);
}
