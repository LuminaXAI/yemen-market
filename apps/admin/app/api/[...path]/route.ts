import{NextRequest,NextResponse}from'next/server';
import{stripDeliveryOtp}from'@/lib/logic';
/** BFF لوحة الإدارة: جلسة كوكيز httpOnly، وسيط وحيد للـAPI، إدارة فقط. إبطال رمز الوصول دائم في قاعدة API (DB-7) لا ذاكرة هنا. */
export const runtime='nodejs';export const dynamic='force-dynamic';
const API=process.env.API_BASE_URL??'http://localhost:3000';
const ACCESS='ym_admin_access',REFRESH='ym_admin_refresh';
const ALLOWED=/^(content|consents|account|admin|orders|notifications|regions|catalog|product-images|payment-receipts|wallet-topup-receipts|disputes|returns|after-sales|after-sales-evidence|support-attachments|support|suborders|invoices)\//;
type Ctx={params:Promise<{path:string[]}>};
/** الدفعة 23: وصف جهاز تقريبي وبادئة IP مقنّعة فقط إلى API. */
function clientHeaders(req:NextRequest){const ua=req.headers.get('user-agent');const fwd=process.env.TRUST_PROXY==='true'?req.headers.get('x-forwarded-for')?.split(',')[0]?.trim():undefined;let prefix:string|null=null;const m=fwd?.match(/^(\d+\.\d+\.\d+)\.\d+$/);if(m)prefix=m[1]+'.0/24';else if(fwd?.includes(':'))prefix=fwd.split(':').filter(Boolean).slice(0,3).join(':')+'::/48';return{...(ua?{'user-agent':ua}:{}),...(prefix?{'x-ym-client-ip-prefix':prefix}:{})}}

if(process.env.NODE_ENV==='production'&&process.env.NEXT_PHASE!=='phase-production-build'&&process.env.COOKIE_SECURE!=='true')throw new Error('COOKIE_SECURE=true is required in production (batch 26)');
function cookieOpts(maxAge:number){return{httpOnly:true,sameSite:'lax' as const,secure:process.env.COOKIE_SECURE==='true'||process.env.NODE_ENV==='production',path:'/',maxAge}}
function setTokens(res:NextResponse,t:{accessToken:string;refreshToken:string;expiresInSeconds?:number}){res.cookies.set(ACCESS,t.accessToken,cookieOpts(t.expiresInSeconds??900));res.cookies.set(REFRESH,t.refreshToken,cookieOpts(30*24*3600));return res}
function clearTokens(res:NextResponse){res.cookies.set(ACCESS,'',cookieOpts(0));res.cookies.set(REFRESH,'',cookieOpts(0));return res}
async function callApi(path:string,init:RequestInit={}){return fetch(`${API}/${path}`,{...init,cache:'no-store',headers:{'content-type':'application/json',...(init.headers??{})}})}
async function jsonOf(r:Response){const t=await r.text();try{return t?JSON.parse(t):{}}catch{return{messageAr:'استجابة غير مفهومة من الخادم'}}}
function out(body:unknown,status=200){return NextResponse.json(stripDeliveryOtp(body),{status})}
async function outAny(r:Response,path=''){const ct=r.headers.get('content-type')??'';if(((path==='admin/audit/export'||path==='admin/catalog/export')||r.headers.get('content-disposition'))&&r.ok)return new NextResponse(await r.arrayBuffer(),{status:r.status,headers:{'content-type':ct,'content-disposition':r.headers.get('content-disposition')??'attachment','cache-control':'private, no-store','x-content-type-options':'nosniff'}});return out(await jsonOf(r),r.status)}
async function outResponse(r:Response,path=''){const ct=r.headers.get('content-type')??'';if(ct.startsWith('image/'))return new NextResponse(await r.arrayBuffer(),{status:r.status,headers:{'content-type':ct,'cache-control':(path.startsWith('payment-receipts/')||path.startsWith('wallet-topup-receipts/')||path.startsWith('after-sales-evidence/')||path.startsWith('support-attachments/'))?'private, no-store':'private, max-age=600','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"}});return out(await jsonOf(r),r.status)}
async function refreshTokens(req:NextRequest){const refreshToken=req.cookies.get(REFRESH)?.value;if(!refreshToken)return null;const r=await callApi('auth/refresh',{method:'POST',headers:clientHeaders(req),body:JSON.stringify({refreshToken,accessToken:req.cookies.get(ACCESS)?.value})});if(!r.ok)return null;const b=await jsonOf(r);return{...b.data.tokens,user:b.data.user} as{accessToken:string;refreshToken:string;expiresInSeconds:number;user:{role:string}}}

/** الدفعة 33: دفاع BFF — CSRF ومسار ملتوي وحجم جسم وثقة بروكسي. */
const MAX_BODY_BYTES = 6 * 1024 * 1024;
function isSafePathParts(parts: string[]): boolean {
  return (
    parts.length > 0 &&
    parts.every(
      (p) =>
        p.length > 0 &&
        p !== '.' &&
        p !== '..' &&
        !/[\\/\u0000-\u001f\u007f]/.test(p),
    )
  );
}
function isCrossSiteMutation(req: NextRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.get('origin');
  if (origin) {
    try {
      return new URL(origin).host !== req.headers.get('host');
    } catch {
      return true;
    }
  }
  return false;
}
async function readBodyCapped(
  req: NextRequest,
): Promise<{ buffer?: ArrayBuffer; tooLarge?: boolean }> {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return { tooLarge: true };
  }
  if (!req.body) return { buffer: new ArrayBuffer(0) };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return { tooLarge: true };
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { buffer: merged.buffer };
}

async function handle(req:NextRequest,ctx:Ctx){
 const parts=(await ctx.params).path;const path=parts.join('/');const search=req.nextUrl.search;
 if(!isSafePathParts(parts))return out({messageAr:'مسار غير مسموح'},404);
 if(isCrossSiteMutation(req))return out({code:'CSRF_BLOCKED',messageAr:'طلب من موقع آخر مرفوض'},403);
 const capped=await readBodyCapped(req);if(capped.tooLarge)return out({code:'PAYLOAD_TOO_LARGE',messageAr:'حجم الطلب يتجاوز الحد المسموح'},413);
 const bodyBuffer=capped.buffer;const bodyText=bodyBuffer?new TextDecoder().decode(bodyBuffer):undefined;const reqContentType=req.headers.get('content-type');const idempotencyKey=req.headers.get('idempotency-key');
 try{
  if(path==='auth/otp/request'&&req.method==='POST'){const r=await callApi(path,{method:'POST',headers:clientHeaders(req),body:bodyText});return out(await jsonOf(r),r.status)}
  if(path==='auth/otp/verify'&&req.method==='POST'){
    const r=await callApi(path,{method:'POST',headers:clientHeaders(req),body:bodyText});const b=await jsonOf(r);
    if(!r.ok)return out(b,r.status);
    const d=b.data;
    if(d?.user?.role!=='admin'){ // منع غير الإدارة وإبطال جلسته فوراً
      await callApi('auth/logout',{method:'POST',headers:{authorization:`Bearer ${d.tokens.accessToken}`},body:JSON.stringify({refreshToken:d.tokens.refreshToken})}).catch(()=>undefined);
      return out({code:'ADMIN_ONLY',messageAr:'هذه اللوحة للإدارة فقط، وهذا الرقم ليس حساب إدارة'},403);
    }
    return setTokens(out({data:{user:d.user}}),d.tokens);
  }
  if(path==='auth/logout'&&req.method==='POST'){
    const access=req.cookies.get(ACCESS)?.value,refreshToken=req.cookies.get(REFRESH)?.value;
    if(access)await callApi('auth/logout',{method:'POST',headers:{authorization:`Bearer ${access}`},body:JSON.stringify({refreshToken})}).catch(()=>undefined);
    return clearTokens(out({data:{loggedOut:true}}));
  }
  if(path!=='auth/me'&&!path.startsWith('auth/sessions')&&!ALLOWED.test(path+'/'))return out({messageAr:'مسار غير مسموح في لوحة الإدارة'},404);
  if(path.startsWith('product-images/')&&req.method==='GET'){const r=await callApi(path+search);return outResponse(r,path)}
  // إيصال دفع خاص: رابط موقّع قصير للجمهور الإداري، بلا تخزين مؤقت.
  if(path.startsWith('payment-receipts/')&&req.method==='GET'){const r=await callApi(path+search);return outResponse(r,path)}
  if(path.startsWith('wallet-topup-receipts/')&&req.method==='GET'){const r=await callApi(path+search);return outResponse(r,path)}
  if(path.startsWith('after-sales-evidence/')&&req.method==='GET'){const r=await callApi(path+search);return outResponse(r,path)}
  if(path.startsWith('after-sales-evidence/upload/')&&req.method==='PUT'){const r=await callApi(path,{method:'PUT',body:bodyBuffer,headers:{...(reqContentType?{'content-type':reqContentType}:{})}});return out(await jsonOf(r),r.status)}
  if(path.startsWith('support-attachments/')&&req.method==='GET'){const r=await callApi(path+search);return outResponse(r,path)}
  if(path.startsWith('support-attachments/upload/')&&req.method==='PUT'){const r=await callApi(path,{method:'PUT',body:bodyBuffer,headers:{...(reqContentType?{'content-type':reqContentType}:{})}});return out(await jsonOf(r),r.status)}
  const access=req.cookies.get(ACCESS)?.value;
  const attempt=async(token?:string)=>callApi(path+search,{method:req.method,body:bodyBuffer,headers:{...(token?{authorization:`Bearer ${token}`}:{}),...(idempotencyKey?{'idempotency-key':idempotencyKey}:{}),...(reqContentType?{'content-type':reqContentType}:{})}});
  let r=await attempt(access);
  if(r.status===401){const t=await refreshTokens(req);if(t&&t.user?.role==='admin'){r=await attempt(t.accessToken);const res=await outAny(r,path);return r.ok||r.status!==401?setTokens(res,t):clearTokens(res)}return clearTokens(out({code:'SESSION_EXPIRED',messageAr:'انتهت الجلسة، سجّل الدخول من جديد'},401))}
  return outAny(r,path);
 }catch{return out({code:'API_UNREACHABLE',messageAr:'تعذّر الوصول إلى خادم المتجر، تأكد أنه يعمل ثم حاول مرة أخرى'},502)}
}
export const GET=handle,POST=handle,PATCH=handle,DELETE=handle,PUT=handle;
