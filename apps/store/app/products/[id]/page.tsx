import type{Metadata}from'next';
import{notFound}from'next/navigation';
import{closureNoticeText,minPriceYer,productImageSrc,productPath,ratingLabel,stars,stockLabel,storePath,yer,type Product,type ProductReviews,type PublicProductQuestions,type Seller,type Category}from'@/lib/logic';
import ReviewReportButton from'./review-report';
import ReviewHelpfulButton from'./review-helpful';
import ProductQuestionsSection from'./product-questions';
import ProductActions from'./product-actions';
import { serverT } from '../../server-language';
import { formatDate, dataTextFor } from '@/lib/i18n';
export const dynamic='force-dynamic';
const API=process.env.API_BASE_URL??'http://localhost:3000';
const ORIGIN=process.env.NEXT_PUBLIC_STORE_ORIGIN??'http://localhost:3002';
async function fetchJson<T>(path:string):Promise<T|null>{
  try{const r=await fetch(`${API}/${path}`,{cache:'no-store'});if(!r.ok)return null;return await r.json() as T}catch{return null}
}
async function load(id:string,sort:string='recent'){
  const[p,sellers,categories,reviews,related,questions]=await Promise.all([
    fetchJson<{data:Product}>(`catalog/products/${encodeURIComponent(id)}`),
    fetchJson<{data:Seller[]}>('catalog/sellers'),
    fetchJson<{data:Category[]}>('catalog/categories'),
    fetchJson<{data:ProductReviews}>(`catalog/products/${encodeURIComponent(id)}/reviews?sort=${sort==='helpful'?'helpful':'recent'}`),
    fetchJson<{data:Product[]}>(`catalog/products/${encodeURIComponent(id)}/related`),
    fetchJson<{data:PublicProductQuestions}>(`catalog/products/${encodeURIComponent(id)}/questions?pageSize=10`)]);
  if(!p)return null;
  return{product:p.data,seller:p.data.seller??sellers?.data.find(s=>s.id===p.data.sellerId),category:p.data.category??categories?.data.find(c=>c.id===p.data.categoryId),reviews:reviews?.data??null,related:related?.data??[],questions:questions?.data??null};
}
export async function generateMetadata({params}:{params:Promise<{id:string}>}):Promise<Metadata>{
  const{id}=await params;const{lang,t}=await serverT();const loaded=await load(id);
  if(!loaded)return{title:t('store.product.product-not-found')};
  const{product,seller}=loaded;const price=minPriceYer(product);
  const title=`${dataTextFor(lang, product.nameAr, product.nameEn)}${price!==null?` — ${yer(price,lang)}`:''}`;
  const description=t('store.product.cash-on-delivery-and-delivery-inside',{v0:String(dataTextFor(lang, product.descriptionAr, product.descriptionEn)),v1:String(seller?t('store.product.from-in',{v0:String(dataTextFor(lang, seller.nameAr, seller.nameEn)),v1:String(dataTextFor(lang, seller.cityAr, seller.cityEn))}):'')});
  const rawImage=product.images.find(i=>i.url)?.variants?.large??product.images.find(i=>i.url)?.url;const image=rawImage?(rawImage.startsWith('/product-images/')?`${API}${rawImage}`:rawImage):undefined;
  return{title,description,
    alternates:{canonical:`${ORIGIN}${productPath(product)}`},
    openGraph:{title,description,locale:lang==='en'?'en_US':'ar_YE',type:'website',url:`${ORIGIN}${productPath(product)}`,...(image?{images:[image]}:{})},
    twitter:{card:image?'summary_large_image':'summary',title,description,...(image?{images:[image]}:{})}};
}
export default async function ProductPage({params,searchParams}:{params:Promise<{id:string}>;searchParams:Promise<{sort?:string}>}){
  const{id}=await params;const{sort:sortParam}=await searchParams;const sort=sortParam==='helpful'?'helpful':'recent';const{lang,t}=await serverT();const loaded=await load(id,sort);
  if(!loaded)notFound();
  const{product,seller,category,reviews,related,questions}=loaded;const price=minPriceYer(product);
  const image=product.images.find(i=>i.url);
  return(<main id="main" className="wrap">
    <header className="topbar" style={{borderRadius:'0 0 22px 22px'}}><div className="topbar-in" style={{paddingInline:18}}>
      <a className="brand" href="/"><span className="brand-mark" aria-hidden>{t('store.category.y')}</span><span>{t('app.store')}<small>{t('store.category.sanaa-first-cash-on-delivery')}</small></span></a>
    </div></header>
    <article className="product-hero">
      <div><div className="product-thumb">{image&&productImageSrc(image,'large')?<img src={productImageSrc(image,'large')} alt={dataTextFor(lang, image.altAr??product.nameAr, image.altEn??product.nameEn)} width={960} height={720} loading="eager" fetchPriority="high" decoding="async" style={{width:'100%',height:'auto',aspectRatio:'4 / 3',objectFit:'cover',maxHeight:420,borderRadius:26}}/>:<span aria-hidden="true">🛍️</span>}</div>
      {product.images.length>1&&<div style={{display:'flex',gap:8,flexWrap:'wrap',marginTop:10}}>{product.images.map((img,i)=>{const src=productImageSrc(img,'thumb');return src?<img key={img.id??i} src={src} alt={dataTextFor(lang, img.altAr??product.nameAr, img.altEn??product.nameEn)} width={84} height={64} loading="lazy" decoding="async" style={{width:84,height:64,objectFit:'cover',borderRadius:12}}/>:null})}</div>}</div>
      <div>
        {product.isDemo&&<span className="demo">{t('store.product.demo-product-before-the-real-launch')}</span>}
        <h1 style={{margin:'8px 0'}}>{dataTextFor(lang, product.nameAr, product.nameEn)}</h1>
        <p className="seller">{category?`${dataTextFor(lang, category.nameAr, category.nameEn)} · `:''}{seller?<a href={storePath(seller)}>{dataTextFor(lang, seller.nameAr, seller.nameEn)} — {dataTextFor(lang, seller.cityAr, seller.cityEn)}</a>:t('store.product.local-seller')}{seller?.isDemo?t('store.product.demo-store'):''}</p>
        <p>{dataTextFor(lang, product.descriptionAr, product.descriptionEn)}</p>
        {(product.sellerClosure??seller?.closure)&&<p className="stock-low" role="status" style={{fontWeight:800}}>⏸️ {closureNoticeText(product.sellerClosure??seller?.closure,lang)}</p>}
        <p className={price===null?'stock-out':'stock-ok'}>{stockLabel(product,lang)}</p>
        <ProductActions product={product}/>
        <p className="seller">{t('store.product.pay-cash-on-delivery-your-private')}</p>
      </div>
    </article>
    <section className="panel" style={{margin:'0 auto 24px',maxWidth:900}}>
      <h2>{t('store.product.reviews-from-buyers-who-actually-received')}</h2>
      <p className="seller">{ratingLabel(reviews?.ratingAverage??product.ratingAverage??null,reviews?.ratingCount??product.ratingCount??0,lang)}</p>
      <p className="seller">{t('store.product.helpfulNote')}</p>
      <nav aria-label={t('store.product.reviews-from-buyers-who-actually-received')} style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        <a className="btn btn-ghost btn-sm" aria-current={sort==='recent'?'page':undefined} href={`/products/${encodeURIComponent(id)}`}>{t('store.product.reviewsSortRecent')}</a>
        <a className="btn btn-ghost btn-sm" aria-current={sort==='helpful'?'page':undefined} href={`/products/${encodeURIComponent(id)}?sort=helpful`}>{t('store.product.reviewsSortHelpful')}</a>
      </nav>
      {(reviews?.reviews??[]).map(r=>(
        <article key={r.id} style={{borderTop:'1px solid var(--line,#ddd)',padding:'10px 0'}}>
          <span aria-label={t('store.product.of-5',{v0:String(r.rating)})}>{stars(r.rating)}</span>{' '}
          <strong>{t('store.product.verified-purchase-customer')}</strong>{' '}
          <span className="seller">{formatDate(r.createdAt,lang)}</span>
          {r.comment&&<p>{r.comment}</p>}
          {r.sellerReply&&<p className="seller"><strong>{t('store.product.sellerReply')}:</strong> {r.sellerReply.text}</p>}
          <ReviewHelpfulButton productId={product.id} reviewId={r.id} initialCount={r.helpfulCount??0}/>{' '}
          <ReviewReportButton reviewId={r.id}/>
        </article>))}
      {(reviews?.reviews??[]).length===0&&<p className="seller">{t('store.product.be-the-first-to-review-after')}</p>}
    </section>
    <ProductQuestionsSection productId={product.id} initial={questions}/>
    {related.length>0&&<section className="panel" style={{margin:'0 auto 24px',maxWidth:900}}>
      <h2>{t('store.product.related-products')}</h2>
      <div className="grid">{related.map(rp=>{const rpPrice=minPriceYer(rp);return(
        <article className="card" key={rp.id}>
          <a href={productPath(rp)} aria-label={dataTextFor(lang, rp.nameAr, rp.nameEn)}><div className="thumb" aria-hidden="true">{rp.images[0]&&productImageSrc(rp.images[0],'thumb')?<img src={productImageSrc(rp.images[0],'thumb')} alt="" width={480} height={360} loading="lazy" decoding="async" style={{width:'100%',height:'100%',objectFit:'cover',borderRadius:14}}/>:'🛍️'}</div></a>
          {rp.isDemo&&<span className="demo">{t('store.category.demo-product')}</span>}
          <h3><a href={productPath(rp)}>{dataTextFor(lang, rp.nameAr, rp.nameEn)}</a></h3>
          <span className="price">{rpPrice!==null?yer(rpPrice,lang):t('store.category.unavailable')}</span>
          {rp.sellerClosure&&<span className="stock-low" role="status">⏸️ {closureNoticeText(rp.sellerClosure,lang)}</span>}
          <span className={rpPrice===null?'stock-out':'stock-ok'}>{stockLabel(rp,lang)}</span>
        </article>)})}</div>
    </section>}
    <script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify({
      '@context':'https://schema.org','@type':'Product',name:dataTextFor(lang,product.nameAr,product.nameEn),
      description:dataTextFor(lang,product.descriptionAr,product.descriptionEn),sku:product.sku,
      ...(seller?{brand:{'@type':'Brand',name:dataTextFor(lang,seller.nameAr,seller.nameEn)}}:{}),
      ...(price!==null?{offers:{'@type':'Offer',priceCurrency:'YER',price,
        availability:'https://schema.org/InStock',url:`${ORIGIN}${productPath(product)}`}}:{}),
      ...((product.ratingCount??0)>0&&product.ratingAverage?{aggregateRating:{'@type':'AggregateRating',ratingValue:product.ratingAverage,reviewCount:product.ratingCount}}:{}),
    }).replace(/</g,'\\u003c')}}/>
    <footer className="footer"><div className="wrap">{t('store.category.yemen-market-sanaa-pilot-launch')}</div></footer>
  </main>);
}
