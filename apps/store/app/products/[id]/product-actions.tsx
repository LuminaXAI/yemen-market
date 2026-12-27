'use client';
import { tt, dataText } from '@/lib/i18n';
import{useEffect,useState}from'react';
import{useLanguage}from'../../language-client';
import{apiErrorMessage,purchasableVariants,savedListDisplayName,variantPrice,whatsAppShareUrl,yer,type Product,type SavedListSummary}from'@/lib/logic';
export default function ProductActions({product}:{product:Product}){
  useLanguage(); // اشتراك لغة (الدفعة 47)
  const variants=purchasableVariants(product);
  const[selected,setSelected]=useState(variants[0]?.id??'');
  const[qty,setQty]=useState(1);const[busy,setBusy]=useState(false);const[msg,setMsg]=useState('');
  const[savedLists,setSavedLists]=useState<SavedListSummary[]>([]);
  useEffect(()=>{fetch('/api/customer/recently-viewed',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id})}).catch(()=>undefined)},[product.id]);
  useEffect(()=>{let live=true;fetch('/api/customer/saved-lists').then(async r=>{if(!r.ok)return;const b=await r.json().catch(()=>({}));if(live)setSavedLists(b.data?.lists??[])}).catch(()=>undefined);return()=>{live=false}},[]);
  const current=product.variants.find(v=>v.id===selected);
  const add=async()=>{setBusy(true);setMsg('');
    try{const r=await fetch('/api/cart/items',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id,variantId:selected,quantity:qty})});
      const b=await r.json().catch(()=>({}));
      if(r.status===401){setMsg(tt('store.product.sign-in-first-from-the-home'));return}
      if(!r.ok)throw new Error(apiErrorMessage(b));
      setMsg(tt('store.product.added-to-your-cart-continue-from'));}
    catch(e){setMsg(e instanceof Error?e.message:tt('store.product.could-not-add-it'))}finally{setBusy(false)}};
  const save=async(kind:'favorites'|'compare')=>{
    try{const r=await fetch(`/api/customer/${kind}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id})});
      const b=await r.json().catch(()=>({}));
      if(r.status===401){setMsg(tt('store.product.sign-in-first-from-the-home-2'));return}
      if(!r.ok)throw new Error(apiErrorMessage(b));
      setMsg(kind==='favorites'?tt('store.product.saved-to-your-favorites-we-will'):tt('store.product.added-to-comparison-open-my-comparison'));}
    catch(e){setMsg(e instanceof Error?e.message:tt('store.product.could-not-save-it'))}};
  const addToSavedList=async(listId:string)=>{
    if(!listId||!selected)return;
    try{const r=await fetch(`/api/customer/saved-lists/${encodeURIComponent(listId)}/items`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({productId:product.id,variantId:selected,quantity:qty})});
      const b=await r.json().catch(()=>({}));
      if(r.status===401){setMsg(tt('store.savedLists.signInFirst'));return}
      if(!r.ok)throw new Error(apiErrorMessage(b));
      setMsg(tt('store.savedLists.addedToList'));}
    catch(e){setMsg(e instanceof Error?e.message:tt('store.savedLists.failed'))}};
  const copy=async()=>{try{await navigator.clipboard.writeText(window.location.href);setMsg(tt('store.product.product-link-copied'))}catch{setMsg(window.location.href)}};
  return(<div>
    <div className="variant" role="group" aria-label={tt('store.product.choose-the-variant')}>
      {product.variants.map(v=>{const ok=v.isActive!==false&&v.stock>0;return(
        <button key={v.id} disabled={!ok} aria-pressed={selected===v.id} onClick={()=>setSelected(v.id)}>
          {dataText(v.nameAr, v.nameEn)} — {yer(variantPrice(product,v))}{ok?tt('store.product.left',{v0:String(v.stock)}):tt('store.product.out-of-stock')}
        </button>)})}
    </div>
    {current&&<p className="price">{yer(variantPrice(product,current))}</p>}
    <div className="row">
      <span className="qty"><button aria-label={tt('store.product.decrease-quantity')} onClick={()=>setQty(Math.max(1,qty-1))}>−</button><b>{qty}</b><button aria-label={tt('store.product.increase-quantity')} onClick={()=>setQty(Math.min(20,qty+1))}>+</button></span>
      <button className="btn btn-gold" disabled={busy||!selected} onClick={()=>void add()}>{busy?tt('store.product.adding'):tt('store.product.add-to-cart')}</button>
      <a className="btn btn-ghost" href={whatsAppShareUrl(product,typeof window!=='undefined'?window.location.origin:'')} target="_blank" rel="noreferrer">{tt('store.product.share-on-whatsapp')}</a>
      <button className="btn btn-ghost" onClick={()=>void copy()}>{tt('store.product.copy-link')}</button>
      <a className="btn btn-ghost" href="/">{tt('store.product.back-to-the-store')}</a>
    </div>
    <div className="row" style={{marginTop:10}}>
      <button className="btn btn-ghost btn-sm" onClick={()=>void save('favorites')}>{tt('store.product.add-to-favorites')}</button>
      <button className="btn btn-ghost btn-sm" onClick={()=>void save('compare')}>{tt('store.product.add-to-comparison')}</button>
      <select aria-label={tt('store.savedLists.addToList')} defaultValue="" disabled={!selected} onChange={e=>{void addToSavedList(e.target.value);e.target.value=''}}>
        <option value="">{tt('store.savedLists.addToList')}</option>
        {savedLists.map(l=><option key={l.id} value={l.id}>{savedListDisplayName(l)}</option>)}
      </select>
    </div>
    {msg&&<p role="status" style={{fontWeight:800}}>{msg}</p>}
  </div>);
}
