'use strict';
/* Kamakshi Handlooms — Private Admin Portal (online-only, no installable app)
   Security model: Neon Managed Better Auth (email+password, then emailed
   one-time code step-up; authenticator TOTP MFA is roadmap-only on Neon
   Managed Auth, verified 2026-12-31) + single-admin allowlist + Postgres
   Row Level Security via Neon Data API. Anonymous can read ONLY published
   products. No connection string/secret ever in browser code.
   If config.js is empty the portal runs in clearly-labelled DEMO mode with
   EMPTY data in localStorage — no demo numbers, no network writes. */
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const cfg=window.KAMAKSHI_CONFIG||{};
const CONFIGURED=!!(cfg.NEON_AUTH_URL&&cfg.NEON_DATA_API_URL);
let user=null, role='admin', currentPartnerId=null, currentPartner=null, previewingPartner=false, demo=!CONFIGURED, sessionToken='', refreshToken='', jwtCache={token:'',exp:0}, otpPending=false, lastActivity=0;
const num=n=>{const v=Number(n);return Number.isFinite(v)?v:0};
const INR=n=>'₹'+num(n).toLocaleString('en-IN',{maximumFractionDigits:0});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const COURTS=['Temple Morning','Onam','Wedding Guest','Festival Evening','Grihapravesham','Everyday Grace'];
const WEAVES=['Single Mundu','Double Mundu','Kara Border','Tissue Kasavu','TN Cotton — Negamam','TN Cotton — Kovai Kora'];
/* SKU codes: KH-<weave code>-<sequential number>, e.g. KH-SM-001.
   Kasavu weaves SM/DM/KB/TK; Tamil Nadu cotton NG/KK. */
const WEAVE_SKU_CODES={'Single Mundu':'SM','Double Mundu':'DM','Kara Border':'KB','Tissue Kasavu':'TK','TN Cotton — Negamam':'NG','TN Cotton — Kovai Kora':'KK'};
function nextSku(weave,excludeId){
 const code=WEAVE_SKU_CODES[weave]||'KS', prefix='KH-'+code+'-';
 const re=new RegExp('^'+prefix+'(\\d+)$','i'); let max=0;
 (DB.products||[]).forEach(x=>{if(excludeId&&x.id===excludeId)return;const m=re.exec(String(x.sku||'').trim());if(m)max=Math.max(max,parseInt(m[1],10))});
 return prefix+String(max+1).padStart(3,'0');
}
function skuTaken(sku,excludeId){
 const v=String(sku||'').trim().toLowerCase();
 return (DB.products||[]).some(x=>x.id!==excludeId&&String(x.sku||'').trim().toLowerCase()===v);
}
const slugify=x=>String(x||'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
function slugTaken(slug,excludeId){const v=slugify(slug);
 return (DB.products||[]).some(x=>x.id!==excludeId&&slugify(x.slug||x.sku)===v)}
function galleryOf(p){let g=p?.gallery_urls;try{g=typeof g==='string'?JSON.parse(g||'[]'):g}catch(e){g=String(g||'').split('|')}
 return (Array.isArray(g)?g:[]).filter(u=>typeof u==='string'&&u)}
/* ---------- auto-generated document codes ----------
   Every code is PREFIX-YEAR-SEQUENCE (INV-2027-0001). Sequence is the max
   of existing records and a persisted counter, so deleting a record does
   not cause its number to be reused on this device. Codes stay editable;
   uniqueness is validated before save. */
const CODE_PREFIX={order:'ORD',quotation:'QT',proforma:'QT',invoice:'INV',credit:'CN',debit:'DN',
 challan:'DC',payout:'PAY',receipt:'RCPT',po:'PO',grn:'GRN',batch:'BATCH',return:'RET',rto:'RTO',
 expense:'EXP',settlement:'STL',weaver:'WVR',reorder:'REQ',dispatch:'DSP',partner_return:'RTW',announcement:'NOTICE'};
const DOC_KIND={'Quotation':'quotation','Proforma':'proforma','Tax Invoice':'invoice','Credit Note':'credit',
 'Debit Note':'debit','Delivery Challan':'challan','Weaver Payout Statement':'payout','Payment Receipt':'receipt'};
function codeRecords(kind){
 const inv=DB.invoices||[];
 switch(kind){
  case 'order':return (DB.orders||[]).map(o=>o.no);
  case 'po':return (DB.purchase_orders||[]).map(x=>x.no);
  case 'grn':return (DB.grns||[]).map(x=>x.no);
  case 'batch':return (DB.batches||[]).map(x=>x.code);
  case 'return':case 'rto':return (DB.returns||[]).map(x=>x.ref);
  case 'expense':return (DB.expenses||[]).map(x=>x.no);
  case 'settlement':return (DB.settlements||[]).map(x=>x.ref);
  case 'weaver':return (DB.weavers||[]).map(x=>x.code);
  case 'reorder':return (DB.reorder_requests||[]).map(x=>x.code);
  case 'dispatch':return (DB.dispatch_tasks||[]).map(x=>x.code);
  case 'partner_return':return (DB.partner_returns||[]).map(x=>x.code);
  case 'announcement':return (DB.partner_announcements||[]).map(x=>x.code);
  case 'payout':return [...inv.map(i=>i.no),...(DB.partner_payouts||[]).map(x=>x.statement_no)];
  case 'receipt':return [...inv.map(i=>i.no),...(DB.payments||[]).map(x=>x.ref)];
  default:return inv.map(i=>i.no); // all billing documents share one register
 }
}
function readCounters(){try{return JSON.parse(localStorage.getItem('kamakshi-counters-v1'))||{}}catch(e){return{}}}
function bumpCounter(code){
 const m=/^([A-Z]+)-(\d{4})-(\d+)$/i.exec(String(code||'').trim()); if(!m)return;
 const key=m[1].toUpperCase()+'-'+m[2], n=parseInt(m[3],10), c=readCounters();
 if(n>(c[key]||0)){c[key]=n;try{localStorage.setItem('kamakshi-counters-v1',JSON.stringify(c))}catch(e){}}
}
function nextCode(kind,year=new Date().getFullYear()){
 const prefix=CODE_PREFIX[kind]||'DOC';
 const re=new RegExp('^'+prefix+'-'+year+'-(\\d+)$','i');
 const legacy=new RegExp('^KH/'+prefix+'/'+year+'/(\\d+)$','i'); // old KH/INV/2026/0001
 let max=readCounters()[prefix+'-'+year]||0;
 codeRecords(kind).forEach(v=>{const m=re.exec(String(v||'').trim())||legacy.exec(String(v||'').trim());
  if(m)max=Math.max(max,parseInt(m[1],10))});
 if(kind==='order')(DB.orders||[]).forEach(o=>{const m=/^KH-(\d+)$/.exec(String(o.no||''));if(m)max=Math.max(max,parseInt(m[1],10)-1000)});
 return prefix+'-'+year+'-'+String(max+1).padStart(4,'0');
}
function codeTaken(kind,code){
 const v=String(code||'').trim().toLowerCase();
 return codeRecords(kind).some(x=>String(x||'').trim().toLowerCase()===v);
}
function codeField(label,kind){
 return `<label>${label}<input name="code" id="f-code" value="${nextCode(kind)}" required autocomplete="off" spellcheck="false">
 <small class="hint">Auto-generated — you can edit it, but it must be unique and numbers are never reused.</small>
 <small class="field-error" id="f-code-error" role="alert" hidden></small></label>`;
}
function wireCode(kind){
 const input=$('#f-code'),err=$('#f-code-error'); let touched=false;
 const check=()=>{const v=input.value.trim();let msg='';
  if(!v)msg='Code is required — leave the auto-generated code or type your own.';
  else if(/\s/.test(v))msg='Code cannot contain spaces — e.g. '+nextCode(kind)+'.';
  else if(codeTaken(kind,v))msg=`${v.toUpperCase()} is already used. Choose a different code — try ${nextCode(kind)}.`;
  err.textContent=msg;err.hidden=!msg;input.setAttribute('aria-invalid',msg?'true':'false');return !msg};
 input.addEventListener('input',()=>{touched=true;check()});
 return{check,isTouched:()=>touched,
  refresh(newKind){kind=newKind;if(!touched)input.value=nextCode(kind);check()},
  value(){input.value=input.value.trim().toUpperCase();return input.value}};
}
function simpleForm(title,fieldsHtml,onSave){
 modal(`<h3>${title}</h3><form id="sf">${fieldsHtml}<button class="gold">Save</button></form>`);
 $('#sf').onsubmit=e=>{e.preventDefault();onSave(Object.fromEntries(new FormData(e.target)),e.target)};
}
const today=()=>new Date().toISOString().slice(0,10);
const STAGES=['New','Confirmed','QC Photo Pending','Packed','Dispatched','In Transit','Out for Delivery','Delivered','Return Window','Payout Due','Completed','NDR','RTO','Return','Cancelled','On Hold'];

/* ---------- clean accounts: NO demo numbers anywhere ---------- */
const emptyDB=()=>({products:[],orders:[],payments:[],expenses:[],settlements:[],
 weavers:[],partner_users:[],partner_payouts:[],reorder_requests:[],partner_announcements:[],dispatch_tasks:[],partner_returns:[],purchase_orders:[],grns:[],batches:[],invoices:[],returns:[],audit:[],stock_adjustments:[],
 settings:{margin_pct:30,gst_rate:5,payout_days:7,low_stock:3}});
const seed=emptyDB();
let DB;
function loadDB(){
 // Live mode always starts clean; Neon sync (even an empty result) replaces it.
 if(!demo){DB=emptyDB();try{localStorage.removeItem('kamakshi-admin-demo')}catch(e){}return}
 try{const raw=JSON.parse(localStorage.getItem('kamakshi-admin-demo'));
  DB=raw?{...emptyDB(),...raw,settings:{...emptyDB().settings,...(raw.settings||{})}}:emptyDB();
 }catch(e){DB=emptyDB()}
 // Purge any legacy illustrative/sample rows saved by older demo builds,
 // keeping anything the owner entered themselves.
 const sampleOrderNos=new Set((DB.orders||[]).filter(o=>o.illustrative||/^Sample Customer/i.test(o.customer||'')).map(o=>o.no));
 DB.products=(DB.products||[]).filter(x=>!x.illustrative&&!/^Illustrative/i.test(x.weaver||''));
 DB.orders=(DB.orders||[]).filter(x=>!x.illustrative&&!/^Sample Customer/i.test(x.customer||''));
 DB.payments=(DB.payments||[]).filter(x=>!sampleOrderNos.has(x.order));
 DB.expenses=(DB.expenses||[]).filter(x=>!/\(sample\)/i.test(x.head||''));
 DB.settlements=(DB.settlements||[]).filter(x=>!/sample/i.test(x.source||'')&&!/^SAMPLE-/i.test(x.utr||'')&&!sampleOrderNos.has(x.order));
 DB.weavers=(DB.weavers||[]).filter(x=>!/^Illustrative/i.test(x.name||''));
 DB.purchase_orders=(DB.purchase_orders||[]).filter(x=>!/^Illustrative/i.test(x.supplier||'')&&!/^Sample/i.test(x.status||''));
 DB.returns=(DB.returns||[]).filter(x=>!/sample/i.test(x.order||''));
 DB.invoices=(DB.invoices||[]).filter(x=>!sampleOrderNos.has(x.order));
 DB.audit=(DB.audit||[]).filter(x=>!/demo seed|illustrative/i.test(x.action||''));
 try{localStorage.setItem('kamakshi-admin-demo',JSON.stringify(DB))}catch(e){}
}
function saveDB(){if(demo)localStorage.setItem('kamakshi-admin-demo',JSON.stringify(DB));$('#sync-state').textContent='';}
loadDB();
function audit(action){DB.audit.unshift({id:'a'+Date.now(),at:new Date().toISOString(),actor:user?.email||'demo',action});saveDB();}

/* ---------- money maths (GST-exclusive margins) ---------- */
function orderMath(o){
 const net=num(o.gross)-num(o.discount)+num(o.shipping);
 const taxable=net/(1+num(o.gst_rate??5)/100), gst=net-taxable;
 const cm1=taxable-num(o.weaver_cost);               // after weaver cost, ex-GST
 const cm2=cm1-num(o.fees);                          // after gateway/COD fees, ex-GST
 return{net,taxable,gst,cm1,cm2};
}
const sum=(a,f)=>(a||[]).reduce((t,x)=>t+num(f(x)),0);
function table(headers,rows,emptyMsg='No records yet.'){return `<div class="tablewrap"><table><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.join('')||`<tr><td colspan="${headers.length}">${esc(emptyMsg)}</td></tr>`}</tbody></table></div>`}
function download(name,text,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
function toCSV(rows){if(!rows.length)return'';const k=Object.keys(rows[0]);return[k.join(','),...rows.map(r=>k.map(x=>`"${String(r[x]??'').replace(/"/g,'""')}"`).join(','))].join('\n')}
function exportCSV(name,rows){download(name,toCSV(rows));audit('Exported '+name)}
function parseCSV(text){const[head,...lines]=text.trim().split(/\r?\n/);const k=head.split(',').map(s=>s.trim().replace(/^"|"$/g,''));return lines.filter(Boolean).map(l=>{const v=l.match(/("([^"]|"")*"|[^,]*)/g).filter((_,i)=>i%2===0).map(s=>s.replace(/^"|"$/g,'').replace(/""/g,'"'));return Object.fromEntries(k.map((key,i)=>[key,v[i]??'']))})}
function modal(html){if(!String(html||'').trim()){$('#modal').hidden=true;return}$('#modal-body').innerHTML=html;$('#modal').hidden=false}
function closeModal(){$('#modal').hidden=true;$('#modal-body').innerHTML=''}
$('#modal-close').onclick=closeModal;
$('#modal').addEventListener('click',e=>{if(e.target.id==='modal')closeModal()});
addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#modal').hidden)closeModal()});


/* ---------- product picture upload ----------
   Uploaded pictures are resized/compressed in the browser (max 1200px,
   WebP where supported, JPEG fallback) and stored as a data URL in the
   product's photo_url field, which syncs to Neon products.photo_url.
   A plain image URL can be pasted instead. */
function productImage(p){return p?.photo_url||p?.image||''}
function thumbHtml(p,cls='thumb'){const src=productImage(p);
 return src?`<img class="${cls}" src="${esc(src)}" alt="${esc(p.name||'Product picture')}" loading="lazy">`
 :`<span class="${cls} thumb-empty" aria-hidden="true">No picture</span>`}
function compressImageFile(file){
 return new Promise((resolve,reject)=>{
  if(!file||!/^image\//.test(file.type||'')){reject(new Error('Please choose an image file (JPG, PNG or WebP).'));return}
  const url=URL.createObjectURL(file), img=new Image();
  img.onload=()=>{try{
    const max=1200, scale=Math.min(1,max/Math.max(img.naturalWidth||img.width,img.naturalHeight||img.height));
    const w=Math.max(1,Math.round((img.naturalWidth||img.width)*scale));
    const h=Math.max(1,Math.round((img.naturalHeight||img.height)*scale));
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fffaf0';ctx.fillRect(0,0,w,h);ctx.drawImage(img,0,0,w,h);
    let out=canvas.toDataURL('image/webp',0.82);
    if(!out.startsWith('data:image/webp'))out=canvas.toDataURL('image/jpeg',0.85);
    URL.revokeObjectURL(url);resolve(out);
   }catch(e){URL.revokeObjectURL(url);reject(e)}};
  img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('That picture could not be read. Try a JPG or PNG.'))};
  img.src=url;
 });
}
function inventoryRows(){return DB.products.map(p=>({sku:p.sku,piece:p.name,stock:num(p.stock),reserved:num(p.reserved),
 available:num(p.stock)-num(p.reserved),sold:num(p.sold),held_by:p.weaver||'',origin:p.origin||'',
 status:p.status||'',alert:num(p.stock)<=DB.settings.low_stock?'Low stock':'OK'}))}
function productExportRows(){return DB.products.map(p=>{const{photo_url,image,gallery_urls,...rest}=p;
 const gal=galleryOf(p).map(u=>/^https?:\/\//i.test(u)?u:'uploaded picture (stored in portal)');
 return{...rest,slug:p.slug||slugify(p.sku),design:p.design||'',video_url:p.video_url||'',
  gallery_urls:gal.join('|'),
  photo_url:/^https?:\/\//i.test(photo_url||image||'')?(photo_url||image):(photo_url||image?'uploaded picture (stored in portal)':'')}})}
function recordStockAdjustment(p,delta,reason,location){
 const adj={id:'sa'+Date.now()+Math.random(),date:today(),sku:p.sku,product:p.name,delta,reason:reason||'Manual adjustment',
  location:location||p.weaver||'',stock_after:p.stock,actor:user?.email||(demo?'demo':''),
  partner_id:p.partner_id||partnerIdForProduct(p)};
 DB.stock_adjustments=DB.stock_adjustments||[];DB.stock_adjustments.unshift(adj);
 audit(`Stock ${delta>0?'+':''}${delta} ${p.sku} — ${adj.reason}${adj.location?' @ '+adj.location:''}`);
 pushStockAdjustment(p,adj);return adj;
}
async function pushStockAdjustment(p,adj){
 if(demo||role==='weaver')return; // weaver writes go through partner_update_stock RPC
 try{await dataFetch('/stock_adjustments',{method:'POST',body:JSON.stringify({
  product_id:/^[0-9a-f-]{36}$/i.test(p.id||'')?p.id:null,delta:adj.delta,
  partner_id:/^[0-9a-f-]{36}$/i.test(adj.partner_id||'')?adj.partner_id:null,actor_email:adj.actor||null,
  reason:`${adj.sku} · ${adj.reason}${adj.location?' @ '+adj.location:''}`})});}
 catch(err){console.warn('Neon stock adjustment sync failed',err);}
}

/* ---------- roles: admin (allowlist) vs weaver (partner_users) ----------
   UI scoping mirrors Neon RLS: a weaver only ever sees rows whose
   partner_id is their own (legacy rows match by partner name). No margins,
   fees, customer details or other partners in the weaver view. */
const isUuid=v=>/^[0-9a-f-]{36}$/i.test(v||'');
function partnerById(id){return (DB.weavers||[]).find(w=>String(w.id)===String(id))||null}
function partnerIdForProduct(p){
 if(!p)return null; if(p.partner_id)return p.partner_id;
 const w=(DB.weavers||[]).find(x=>String(x.name||'').trim().toLowerCase()===String(p.weaver||'').trim().toLowerCase());
 return w?w.id:null;}
function productBelongsTo(p,partnerId){
 if(!p||!partnerId)return false;
 if(String(partnerIdForProduct(p))===String(partnerId))return true;
 const w=partnerById(partnerId);
 return !!(w&&String(p.weaver||'').trim().toLowerCase()===String(w.name||'').trim().toLowerCase());}
function myProducts(){return role==='weaver'?DB.products.filter(p=>productBelongsTo(p,currentPartnerId)):DB.products}
function payoutStatusForOrder(o){
 if(o.stage==='Completed')return 'Paid';
 if(['Payout Due','Delivered','Return Window'].includes(o.stage))return 'Due';
 if(['Cancelled','RTO','Return'].includes(o.stage))return 'On hold';
 return 'Upcoming';}
/* Payment breakup (weaver-safe): gross piece value minus ONLY weaver-relevant
   deductions (return/RTO, damage/QC, advance adjusted, TDS) = net payable.
   Platform margin/fees/customer price never appear here.
   balance due = net payable - paid so far. Legacy rows (amount only) are
   normalised: gross = amount, no deductions, Paid rows count as fully paid. */
const PAYMENT_METHODS=['Bank transfer','UPI','Cash','Cheque','Other'];
function payoutBreakup(x){
 const ded={return_rto:num(x.deduction_return_rto),damage_qc:num(x.deduction_damage_qc),
  advance:num(x.deduction_advance),tds:num(x.deduction_tds)};
 const totalDeductions=ded.return_rto+ded.damage_qc+ded.advance+ded.tds;
 const gross=(x.gross_amount===null||x.gross_amount===undefined||x.gross_amount==='')
  ?num(x.amount)+totalDeductions:num(x.gross_amount);
 const net=Math.max(gross-totalDeductions,0);
 const paid=(x.paid_amount===null||x.paid_amount===undefined||x.paid_amount==='')
  ?(x.status==='Paid'?net:0):num(x.paid_amount);
 const balance=Math.max(net-paid,0);
 const fullyPaid=net>0&&balance<=0&&paid>0;
 const status=fullyPaid?'Paid':(paid>0&&balance>0&&!['On hold','Upcoming'].includes(x.status)?'Partially paid':(x.status||'Due'));
 return{gross,...ded,totalDeductions,net,paid,balance,fullyPaid,status,
  finalAmount:num(x.final_payment_amount)||(fullyPaid?paid:0),
  finalOn:x.final_payment_on||(fullyPaid?(x.paid_on||''):''),
  finalMethod:x.final_payment_method||'',
  finalReference:x.final_payment_reference||x.reference||'',
  lastAmount:num(x.last_payment_amount),lastOn:x.last_payment_on||'',
  lastMethod:x.last_payment_method||'',lastReference:x.last_payment_reference||''};}
function applyBreakup(row){
 const b=payoutBreakup(row);
 row.gross_amount=b.gross;row.amount=b.net;row.paid_amount=b.paid;
 row.net_payable=b.net;row.balance_due=b.balance;row.status=b.status;
 if(b.fullyPaid){row.final_payment_amount=b.finalAmount||b.paid;
  row.final_payment_on=b.finalOn||row.paid_on||today();
  row.paid_on=row.final_payment_on;
  row.reference=row.final_payment_reference||row.reference||'';}
 return row;}
function breakupLines(x){
 const b=payoutBreakup(x);
 const line=(label,val,strong)=>`<div class="bk-line${strong?' bk-strong':''}"><span>${label}</span><span>${val}</span></div>`;
 const dedLine=(label,val)=>val>0?line(label,'− '+INR(val)):'';
 return `<div class="breakup">
  ${line('Gross piece value',INR(b.gross))}
  ${dedLine('Less: Return / RTO',b.return_rto)}
  ${dedLine('Less: Damage / QC',b.damage_qc)}
  ${dedLine('Less: Advance adjusted',b.advance)}
  ${dedLine('Less: TDS',b.tds)}
  ${b.totalDeductions>0?line('Total deductions','− '+INR(b.totalDeductions)):line('Deductions','Nil')}
  ${line('Net payable to you',INR(b.net),true)}
  ${line('Paid so far',INR(b.paid))}
  ${line('Balance due',INR(b.balance),true)}
  ${line('Due date (T+'+DB.settings.payout_days+')',esc(x.due_on||'after delivery + return window'))}
  ${b.fullyPaid
    ?line('Final payment',INR(b.finalAmount)+(b.finalOn?' · '+esc(b.finalOn):'')+(b.finalMethod?' · '+esc(b.finalMethod):'')+(b.finalReference?' · Ref '+esc(b.finalReference):''),true)
    :line('Final payment due',INR(b.balance)+(x.due_on?' · by '+esc(x.due_on):''),true)}
  ${!b.fullyPaid&&b.lastAmount>0?line('Last payment received',INR(b.lastAmount)+(b.lastOn?' · '+esc(b.lastOn):'')+(b.lastMethod?' · '+esc(b.lastMethod):'')+(b.lastReference?' · Ref '+esc(b.lastReference):'')):''}
 </div>`;}
function myPayouts(){
 // Stored payout statements first; locally-derived order rows only fill gaps
 // (demo / before admin generates statements). Amount = partner's own amount.
 const stored=(DB.partner_payouts||[]).filter(x=>String(x.partner_id)===String(currentPartnerId));
 const covered=new Set(stored.map(x=>x.order_no).filter(Boolean));
 const derived=DB.orders.filter(o=>!covered.has(o.no)).filter(o=>{
   const prod=DB.products.find(p=>p.name===o.product||p.sku===o.sku);
   return prod&&productBelongsTo(prod,currentPartnerId);})
  .map(o=>{const prod=DB.products.find(p=>p.name===o.product||p.sku===o.sku);
   return{id:'derived-'+o.no,partner_id:currentPartnerId,statement_no:'',order_no:o.no,
    sku:prod?.sku||'',piece_name:o.product||prod?.name||'',qty:o.qty||1,amount:num(o.weaver_cost),gross_amount:num(o.weaver_cost),paid_amount:o.stage==='Completed'?num(o.weaver_cost):0,
    due_on:'',paid_on:o.stage==='Completed'?o.date:'',status:payoutStatusForOrder(o),derived:true};});
 return [...stored,...derived];}
function mySettlements(){
 const myOrders=new Set(myPayouts().map(x=>x.order_no).filter(Boolean));
 return (DB.settlements||[]).filter(x=>String(x.partner_id||'')===String(currentPartnerId)||myOrders.has(x.order||x.order_no));}
function partnerLoginFor(partnerId){return (DB.partner_users||[]).find(x=>String(x.partner_id)===String(partnerId))||null}

/* ---------- reorder requests (admin -> weaver) ----------
   Admin places a reorder for a low-stock piece; it reflects in that
   weaver's login (own requests only, RLS-scoped). Weaver accepts/declines,
   gives an expected ready date and progresses the status. Admin marks
   Received, which adds the quantity to stock with an adjustment record.
   No prices/margins anywhere in a reorder request. */
const REORDER_STATUSES=['Requested','Accepted','Weaving','Ready','Dispatched','Received','Cancelled'];
const REORDER_PRIORITIES=['Normal','High','Urgent'];
const REORDER_OPEN=['Requested','Accepted','Weaving','Ready','Dispatched'];
function lowStockProducts(){return DB.products.filter(p=>num(p.stock)<=DB.settings.low_stock)}
function reorderProduct(r){return DB.products.find(p=>String(p.id)===String(r.product_id)||(r.sku&&String(p.sku).toLowerCase()===String(r.sku).toLowerCase()))||null}
function openReorderFor(productId){return (DB.reorder_requests||[]).find(r=>String(r.product_id)===String(productId)&&REORDER_OPEN.includes(r.status))||null}
function myReorders(){return (DB.reorder_requests||[]).filter(r=>String(r.partner_id)===String(currentPartnerId))}
function reorderBadgeCount(){
 if(role==='weaver')return myReorders().filter(r=>r.status==='Requested').length;
 return (DB.reorder_requests||[]).filter(r=>r.status==='Requested').length;}
function reorderTag(status){
 const cls=status==='Received'?'ok':status==='Cancelled'?'bad':['Requested','Dispatched'].includes(status)?'warn':'';
 return `<span class="tag ${cls}">${esc(status)}</span>`}
function reorderProgress(r){
 if(r.status==='Cancelled')return `<div class="reorder-progress"><span class="rp-step rp-cancelled">Cancelled${r.response_note?' — '+esc(r.response_note):''}</span></div>`;
 const steps=REORDER_STATUSES.slice(0,6), idx=steps.indexOf(r.status);
 return `<div class="reorder-progress" aria-label="Progress: ${esc(r.status)}">${steps.map((st,i)=>
  `<span class="rp-step${i<idx?' rp-done':i===idx?' rp-now':''}">${st}</span>`).join('<span class="rp-arrow">→</span>')}</div>`}
function createReorder({product,partner_id,qty,needed_by,note,priority}){
 const code=nextCode('reorder');bumpCounter(code);
 const row={id:'req'+Date.now()+Math.random(),code,partner_id,
  product_id:product?product.id:null,sku:product?product.sku:'',piece_name:product?product.name:'',
  qty:Math.max(1,Math.trunc(Number(qty)||1)),needed_by:needed_by||'',priority:priority||'Normal',
  note:String(note||'').trim(),status:'Requested',expected_ready_on:'',response_note:'',
  qc_photo_url:'',expected_dispatch_on:'',requested_by:user?.email||(demo?'demo':''),requested_on:today(),
  accepted_on:'',dispatched_on:'',received_on:'',cancelled_on:''};
 DB.reorder_requests=DB.reorder_requests||[];DB.reorder_requests.unshift(row);
 audit('Reorder '+code+' placed: '+row.qty+' × '+(row.piece_name||row.sku)+' -> '+(partnerById(partner_id)?.name||partner_id));
 saveDB();pushReorder(row);return row;}
function updateReorderStatus(r,status,expectedReady,responseNote,opts={}){
 if(!r||!REORDER_STATUSES.includes(status))return false;
 r.status=status;
 if(opts.expected_dispatch_on)r.expected_dispatch_on=opts.expected_dispatch_on;
 if(opts.qc_photo_url)r.qc_photo_url=opts.qc_photo_url;
 if(expectedReady!==undefined&&expectedReady!==null&&expectedReady!=='')r.expected_ready_on=expectedReady;
 if(responseNote!==undefined&&responseNote!==null&&String(responseNote).trim()!=='')r.response_note=String(responseNote).trim();
 if(status==='Accepted'&&!r.accepted_on)r.accepted_on=today();
 if(status==='Dispatched'&&!r.dispatched_on)r.dispatched_on=today();
 if(status==='Cancelled'&&!r.cancelled_on)r.cancelled_on=today();
 audit('Reorder '+r.code+' -> '+status+(r.expected_ready_on?' · ready by '+r.expected_ready_on:''));
 saveDB();pushReorder(r);return true;}
function markReorderReceived(r){
 if(!r||r.status==='Received')return false; // never add stock twice
 const p=reorderProduct(r);
 r.status='Received';r.received_on=today();
 if(p){p.stock=num(p.stock)+num(r.qty);
  if(!demo&&isUuid(r.id)){
   // admin_receive_reorder RPC adds stock + adjustment in Neon atomically;
   // local record only here so stock is never added twice.
   DB.stock_adjustments=DB.stock_adjustments||[];
   DB.stock_adjustments.unshift({id:'sa'+Date.now(),date:today(),sku:p.sku,product:p.name,delta:num(r.qty),
    reason:'Reorder received '+r.code,location:partnerById(r.partner_id)?.name||p.weaver,stock_after:p.stock,
    actor:user?.email||'',partner_id:r.partner_id});
  }else{
   recordStockAdjustment(p,num(r.qty),'Reorder received '+r.code,partnerById(r.partner_id)?.name||p.weaver);
   pushProduct(p);}}
 audit('Reorder '+r.code+' received: +'+r.qty+' '+(r.piece_name||r.sku));
 saveDB();pushReorder(r);return true;}

/* ---------- practical ops helpers ---------- */
const DISPATCH_STATUSES=['QC pending','QC photo uploaded','Ready to dispatch','Dispatched','Cancelled'];
const PARTNER_RETURN_STATUSES=['Sent back','In transit','Received by weaver','QC checked','Closed','Cancelled'];
function suggestedReorderQty(p){return Math.max(10,(DB.settings.low_stock*3)-num(p.stock))}
function myAnnouncements(){const rows=(DB.partner_announcements||[]).filter(a=>a.active!==false&&(!a.expires_on||a.expires_on>=today()));
 return role==='weaver'?rows.filter(a=>!a.partner_id||String(a.partner_id)===String(currentPartnerId)):rows}
function myDispatchTasks(){return (DB.dispatch_tasks||[]).filter(x=>String(x.partner_id)===String(currentPartnerId))}
function myPartnerReturns(){return (DB.partner_returns||[]).filter(x=>String(x.partner_id)===String(currentPartnerId))}
function payoutDueCalendar(){
 const groups={};
 (DB.partner_payouts||[]).forEach(x=>{const b=payoutBreakup(x);if(b.balance<=0)return;
  const d=x.due_on||'Date to confirm';groups[d]=groups[d]||{due_on:d,total:0,rows:[]};
  groups[d].total+=b.balance;groups[d].rows.push({x,b});});
 return Object.values(groups).sort((a,b)=>String(a.due_on).localeCompare(String(b.due_on)));}
function opsAuditRows(){return (DB.audit||[]).filter(a=>/reorder|dispatch|announcement|notice|return to weaver|readiness|QC/i.test(a.action||'')).slice(0,30)}
function announcementBoardHtml(){
 const rows=myAnnouncements();if(!rows.length)return '';
 return `<h3>Notice board</h3><div class="grid2">${rows.map(a=>`<div class="card notice-card">
  <span class="tag ${a.priority==='Urgent'?'bad':a.priority==='High'?'warn':'ok'}">${esc(a.priority||'Normal')}</span>
  <b style="font-size:1.05rem">${esc(a.title)}</b><p>${esc(a.body)}</p>
  <small class="muted">${esc(a.code||'')} · ${esc((a.created_at||a.date||'').slice(0,10))}${a.expires_on?' · until '+esc(a.expires_on):''}${role!=='weaver'&&a.partner_id?' · '+esc(partnerById(a.partner_id)?.name||''):role!=='weaver'?' · All weavers':''}</small>
  ${role!=='weaver'?`<br><button class="small" data-deactivate-notice="${esc(a.id)}">Deactivate</button>`:''}
 </div>`).join('')}</div>`;}
function qcPhotoHtml(url,label='QC / dispatch photo'){
 return url?`<div class="qc-photo"><img src="${esc(url)}" alt="${esc(label)}"><small>${esc(label)}</small></div>`:'<span class="muted">No QC photo yet</span>'}

/* ---------- modules ---------- */
const ADMIN_TABS=['Dashboard','Products','Inventory','Reorders','Order Pipeline','Orders','Sales Ledger','Sales Report','Collections','Accounting','Invoices','Reconcile','Partners','Weaver Ledger','GST & Returns','Audit Log','Security'];
const WEAVER_TABS=['My Pieces','Reorder Requests','My Payments','My Profile'];
const TABS=ADMIN_TABS;
let tab='Dashboard';
function visibleTabs(){return role==='weaver'?WEAVER_TABS:ADMIN_TABS}
function renderTabs(){const tabs=visibleTabs();if(!tabs.includes(tab))tab=tabs[0];
 $('#tabs').innerHTML=tabs.map(t=>{const badge=(t==='Reorder Requests'||t==='Reorders')&&reorderBadgeCount()>0
   ?` <span class="tab-badge" aria-label="${reorderBadgeCount()} new">${reorderBadgeCount()}</span>`:'';
  return `<button data-tab="${t}" class="${t===tab?'active':''}">${t}${badge}</button>`}).join('');
 $$('#tabs button').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render()});}
function exceptions(){
 const ex=[];
 DB.orders.filter(o=>o.stage==='NDR').forEach(o=>ex.push(['NDR — call customer',o.no]));
 DB.orders.filter(o=>['New','QC Photo Pending'].includes(o.stage)).forEach(o=>ex.push(['Dispatch SLA at risk',o.no+' · '+o.stage]));
 DB.orders.filter(o=>o.stage==='Payout Due').forEach(o=>ex.push(['Weaver payout due (T+7)',o.no]));
 DB.products.filter(p=>p.stock<=DB.settings.low_stock).forEach(p=>ex.push(['Low stock',p.name+' · '+p.stock+' left'+(openReorderFor(p.id)?' · reorder '+openReorderFor(p.id).code+' open':' · place reorder in Reorders')]));
 (DB.reorder_requests||[]).filter(r=>REORDER_OPEN.includes(r.status)&&r.needed_by&&r.needed_by<today())
  .forEach(r=>ex.push(['Reorder overdue',r.code+' · '+r.piece_name+' · needed '+r.needed_by+' · '+r.status]));
 DB.settlements.filter(s=>s.status!=='Matched').forEach(s=>ex.push(['Unmatched settlement',s.order]));
 return ex;
}
function viewDashboard(){
 const sales=sum(DB.orders,o=>orderMath(o).net), collected=sum(DB.payments,p=>p.amount);
 const pending=DB.orders.filter(o=>o.payment_status!=='Paid').reduce((t,o)=>t+orderMath(o).net,0);
 return `<h2>Palace Dashboard ${demo?'<span class="tag warn">Demo · empty</span>':''}</h2>
 <div class="cards">
  <div class="card">Total sales<b>${INR(sales)}</b>${DB.orders.length} orders</div>
  <div class="card">Collected<b>${INR(collected)}</b>payments received</div>
  <div class="card">Pending collection<b>${INR(pending)}</b>COD / unpaid</div>
  <div class="card">Published pieces<b>${DB.products.filter(p=>p.status==='published').length}</b>of ${DB.products.length} products</div>
  <div class="card">Contribution (CM2, ex-GST)<b>${INR(sum(DB.orders,o=>orderMath(o).cm2))}</b>after weaver + fees</div>
  <div class="card">Exceptions<b>${exceptions().length}</b>need attention</div>
 </div><h3>Exception queue</h3>${table(['Type','Detail'],exceptions().map(e=>`<tr><td>${esc(e[0])}</td><td>${esc(e[1])}</td></tr>`),'No exceptions — all clear.')}`;
}
function viewProducts(){
 return `<h2>Products — Kasavu + TN Cotton (no silk)</h2>
 <div class="toolbar"><input id="q" placeholder="Search name / SKU / weaver"><select id="f-status"><option value="">All status</option><option>published</option><option>draft</option><option>sold_out</option></select>
 <button class="small" id="add-product">+ Add product</button><button class="small" id="exp-products">Export CSV</button>
 <label class="small">Import CSV <input type="file" id="imp-products" accept=".csv" style="width:auto"></label></div>
 <div id="product-list"></div>`;
}
function productRows(){
 const q=($('#q')?.value||'').toLowerCase(), st=$('#f-status')?.value||'';
 const rows=DB.products.filter(p=>(!st||p.status===st)&&(!q||JSON.stringify(p).toLowerCase().includes(q)));
 $('#product-list').innerHTML=table(['Picture','SKU','Piece','Price','Court','Weave','Zari (honest label)','Weaver / Origin','Stock','Status','Featured',''],
  rows.map(p=>`<tr><td>${thumbHtml(p)}</td><td>${esc(p.sku)}</td><td><b>${esc(p.name)}</b><br><small>${esc(p.colour)} · ${esc(p.border)}</small></td>
  <td>${INR(p.price)}<br><small><s>${INR(p.compare_price)}</s></small></td><td>${esc(p.court)}</td><td>${esc(p.weave)}</td><td>${esc(p.zari)}</td>
  <td>${esc(p.weaver)}<br><small>${esc(p.origin)} · GI: ${esc(p.gi)}</small></td><td>${p.stock}</td>
  <td><span class="tag ${p.status==='published'?'ok':p.status==='draft'?'warn':'bad'}">${esc(p.status)}</span></td>
  <td>${[p.featured_finest&&'Finest',p.featured_rail&&'Rail',p.featured_court&&'Court'].filter(Boolean).join(', ')||'—'}</td>
  <td><button class="small" data-edit="${p.id}">Edit</button> <button class="small" data-del="${p.id}">Delete</button></td></tr>`),'No products yet — add your first piece');
 $$('#product-list [data-edit]').forEach(b=>b.onclick=()=>productForm(DB.products.find(p=>p.id===b.dataset.edit)));
 $$('#product-list [data-del]').forEach(b=>b.onclick=()=>{if(confirm('Delete this product?')){DB.products=DB.products.filter(p=>p.id!==b.dataset.del);audit('Deleted product');saveDB();render()}});
}
function productForm(p={}){
 const isNew=!p.id;
 const startWeave=p.weave||WEAVES[0];
 const startSku=isNew?nextSku(startWeave):(p.sku||'');
 modal(`<h3>${p.id?'Edit':'Add'} product</h3><form id="pf">
 <label>SKU<input name="sku" id="pf-sku" value="${esc(startSku)}" required autocomplete="off" spellcheck="false">
 <small class="hint">Auto-generated product code — e.g. KH-SM-001 (Kamakshi Handlooms · Single Mundu · piece 1). Codes: SM Single Mundu, DM Double Mundu, KB Kara Border, TK Tissue Kasavu, NG Negamam, KK Kovai Kora. You can edit it, but every SKU must be unique.</small>
 <small class="field-error" id="pf-sku-error" role="alert" hidden></small></label>
 <label>Shop page link (slug)<input name="slug" id="pf-slug" value="${esc(p.slug||'')}" autocomplete="off" spellcheck="false" placeholder="auto from name">
 <small class="hint">Auto-generated from the piece name. This becomes product.html?slug=… on the shop. Editable, must be unique.</small>
 <small class="field-error" id="pf-slug-error" role="alert" hidden></small></label>
 ${[['name','Name'],['price','Price ₹'],['compare_price','Compare price ₹'],['colour','Colour'],['border','Border'],['design','Design (shop filter)'],['fabric','Fabric'],['origin','Origin village'],['length_blouse','Length & blouse piece'],['stock','Stock qty']].map(([k,l])=>`<label>${l}<input name="${k}" value="${esc(p[k]??'')}" ${['price','compare_price','stock'].includes(k)?'type="number"':''} ${['design','length_blouse'].includes(k)?'':'required'}></label>`).join('')}
 <label>Description<textarea name="description" rows="3">${esc(p.description||'')}</textarea></label>
 <label>Drape video URL<input name="video_url" value="${esc(p.video_url||'')}" placeholder="https://… (mp4 link)" autocomplete="off"></label>
 <label>GI status<input name="gi_status" value="${esc(p.gi_status||p.gi||'Pending verification')}"></label>
 <label>Handloom Mark<input name="handloom_mark" value="${esc(p.handloom_mark||'Pending')}"></label>
 <label>Weaver / Society partner<select name="partner_id" id="pf-partner">
  <option value="">— not linked yet —</option>
  ${(DB.weavers||[]).map(w=>`<option value="${esc(w.id)}" ${String(partnerIdForProduct(p)||'')===String(w.id)?'selected':''}>${esc(w.name)}${w.code?' ('+esc(w.code)+')':''}</option>`).join('')}
 </select><small class="hint">Linking the partner lets that weaver see this piece and update its stock in their login. Add partners in the Partners module.</small></label>
 <input type="hidden" name="weaver" id="pf-weaver-name" value="${esc(p.weaver||'')}">
 <label>Occasion court<select name="court">${COURTS.map(c=>`<option ${p.court===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Weave<select name="weave" id="pf-weave">${WEAVES.map(c=>`<option ${startWeave===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Zari (honest label)<select name="zari">${['Real zari (certified)','Tested zari','Imitation zari (labelled)','No zari'].map(c=>`<option ${p.zari===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Status<select name="status">${['draft','published','sold_out'].map(c=>`<option ${p.status===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <div class="pic-field"><span class="pic-label">Product picture</span>
  <div id="pf-drop" class="dropzone" tabindex="0" role="button" aria-label="Upload product picture">
   <div id="pf-preview">${productImage(p)?`<img class="pic-preview" src="${esc(productImage(p))}" alt="Product picture preview">`:'<span class="muted">No picture yet</span>'}</div>
   <p class="small">Drag &amp; drop a picture here, or <b>click to choose a file</b>.</p>
   <input type="file" id="pf-file" accept="image/*" hidden>
  </div>
  <label>…or paste a picture URL<input name="photo_url" id="pf-photo-url" value="${esc(/^https?:\/\//i.test(productImage(p))?productImage(p):'')}" placeholder="https://…" autocomplete="off"></label>
  <button type="button" class="small" id="pf-remove-pic" ${productImage(p)?'':'hidden'}>Remove picture</button>
  <small class="field-error" id="pf-pic-error" role="alert" hidden></small></div>
 <div class="pic-field"><span class="pic-label">Gallery pictures — full view, pallu &amp; border, blouse piece, fabric close-up (in that order)</span>
  <div id="pf-gallery" style="display:flex;gap:10px;flex-wrap:wrap"></div>
  <label class="small">Add gallery pictures <input type="file" id="pf-gallery-files" accept="image/*" multiple style="width:auto"></label>
  <label>…or add a gallery picture URL<input id="pf-gallery-url" placeholder="https://…" autocomplete="off"></label>
  <button type="button" class="small" id="pf-gallery-add">Add URL to gallery</button>
  <small class="hint">Pictures are compressed in the browser and stored with the product for now; move to Neon storage links when the bucket upload is wired. Keep total gallery under ~2.5 MB.</small>
  <small class="field-error" id="pf-gallery-error" role="alert" hidden></small></div>
 <label><input type="checkbox" name="featured_finest" ${p.featured_finest?'checked':''} style="width:auto"> Finest Pieces</label>
 <label><input type="checkbox" name="featured_rail" ${p.featured_rail?'checked':''} style="width:auto"> Royal Rail</label>
 <label><input type="checkbox" name="featured_court" ${p.featured_court?'checked':''} style="width:auto"> Six Courts</label>
 <button class="gold">Save product</button></form>`);
 const skuInput=$('#pf-sku'), weaveSelect=$('#pf-weave'), skuError=$('#pf-sku-error');
 // Existing products keep their SKU; new ones auto-update with weave
 // until the owner types in the SKU field themselves.
 let skuTouched=!isNew;
 const checkSku=()=>{
  const v=skuInput.value.trim();
  let msg='';
  if(!v)msg='SKU is required — leave the auto-generated code or type your own.';
  else if(/\s/.test(v))msg='SKU cannot contain spaces — use letters, numbers and hyphens, e.g. KH-SM-001.';
  else if(skuTaken(v,p.id))msg=`SKU ${v.toUpperCase()} is already used by another product. Choose a different code — try ${nextSku(weaveSelect.value,p.id)}.`;
  skuError.textContent=msg; skuError.hidden=!msg;
  skuInput.setAttribute('aria-invalid',msg?'true':'false');
  return !msg;
 };
 skuInput.addEventListener('input',()=>{skuTouched=true;checkSku()});
 weaveSelect.addEventListener('change',()=>{
  if(!skuTouched)skuInput.value=nextSku(weaveSelect.value,p.id);
  checkSku();
 });

 // Picture upload: file picker + drag-drop + URL, with live preview.
 let uploadedImage=/^data:/i.test(productImage(p))?productImage(p):'';
 const drop=$('#pf-drop'),fileInput=$('#pf-file'),preview=$('#pf-preview'),
       urlInput=$('#pf-photo-url'),removeBtn=$('#pf-remove-pic'),picError=$('#pf-pic-error');
 const showPic=src=>{preview.innerHTML=src?`<img class="pic-preview" src="${esc(src)}" alt="Product picture preview">`:'<span class="muted">No picture yet</span>';
  removeBtn.hidden=!src;};
 const setPicError=msg=>{picError.textContent=msg||'';picError.hidden=!msg};
 const handleFile=async file=>{if(!file)return;setPicError('');
  try{uploadedImage=await compressImageFile(file);urlInput.value='';showPic(uploadedImage);}
  catch(err){setPicError(err.message||'Picture upload failed.')}};
 drop.addEventListener('click',e=>{if(e.target!==fileInput)fileInput.click()});
 drop.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();fileInput.click()}});
 fileInput.addEventListener('change',()=>{handleFile(fileInput.files&&fileInput.files[0]);fileInput.value=''});
 ['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.add('dragging')}));
 ['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.remove('dragging')}));
 drop.addEventListener('drop',e=>handleFile(e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0]));
 urlInput.addEventListener('input',()=>{const v=urlInput.value.trim();
  if(v){uploadedImage='';showPic(v)}else showPic(uploadedImage)});
 removeBtn.addEventListener('click',()=>{uploadedImage='';urlInput.value='';showPic('');setPicError('')});
 const slugInput=$('#pf-slug'),slugError=$('#pf-slug-error'),nameInput=$('#pf [name="name"]');
 let slugTouched=!!p.slug;
 const checkSlug=()=>{slugInput.value=slugify(slugInput.value||nameInput.value||skuInput.value);
  const msg=slugTaken(slugInput.value,p.id)?'That shop link is already used by another product. Change it slightly.':'';
  slugError.textContent=msg;slugError.hidden=!msg;return !msg};
 nameInput.addEventListener('input',()=>{if(!slugTouched){slugInput.value=slugify(nameInput.value);checkSlug()}});
 slugInput.addEventListener('input',()=>{slugTouched=true;checkSlug()});
 if(!slugInput.value)slugInput.value=slugify(p.name||startSku);
 let gallery=galleryOf(p);
 const galBox=$('#pf-gallery'),galError=$('#pf-gallery-error');
 const galSize=()=>gallery.reduce((t,u)=>t+u.length,0);
 const renderGallery=()=>{galBox.innerHTML=gallery.map((u,i)=>`<span style="text-align:center"><img class="pic-preview" style="width:84px;height:84px;object-fit:cover" src="${esc(u)}" alt="Gallery picture ${i+1}"><br>
   <button type="button" class="small" data-gal-up="${i}" ${i===0?'disabled':''}>←</button>
   <button type="button" class="small" data-gal-down="${i}" ${i===gallery.length-1?'disabled':''}>→</button>
   <button type="button" class="small" data-gal-del="${i}">Remove</button></span>`).join('')||'<span class="muted">No gallery pictures yet</span>';
  galBox.querySelectorAll('[data-gal-del]').forEach(b=>b.onclick=()=>{gallery.splice(+b.dataset.galDel,1);renderGallery()});
  galBox.querySelectorAll('[data-gal-up]').forEach(b=>b.onclick=()=>{const i=+b.dataset.galUp;[gallery[i-1],gallery[i]]=[gallery[i],gallery[i-1]];renderGallery()});
  galBox.querySelectorAll('[data-gal-down]').forEach(b=>b.onclick=()=>{const i=+b.dataset.galDown;[gallery[i+1],gallery[i]]=[gallery[i],gallery[i+1]];renderGallery()});
  const big=galSize()>2500000;galError.textContent=big?'Gallery is over ~2.5 MB. Remove a picture or use image URLs instead.':'';galError.hidden=!big;};
 renderGallery();
 $('#pf-gallery-files').addEventListener('change',async e=>{
  for(const f of Array.from(e.target.files||[])){try{gallery.push(await compressImageFile(f))}catch(err){galError.textContent=err.message;galError.hidden=false}}
  e.target.value='';renderGallery()});
 $('#pf-gallery-add').onclick=()=>{const u=$('#pf-gallery-url').value.trim();
  if(u){gallery.push(u);$('#pf-gallery-url').value='';renderGallery()}};
 $('#pf').onsubmit=e=>{e.preventDefault();
  skuInput.value=skuInput.value.trim().toUpperCase();
  if(!checkSku()){skuInput.focus();return}
  if(!checkSlug()){slugInput.focus();return}
  if(galSize()>2500000){galError.hidden=false;return}
  const f=new FormData(e.target);const d=Object.fromEntries(f);
  ['price','compare_price','stock'].forEach(k=>d[k]=Number(d[k]));
  ['featured_finest','featured_rail','featured_court'].forEach(k=>d[k]=f.has(k));
  d.photo_url=uploadedImage||String(d.photo_url||'').trim()||gallery[0]||'';delete d.image;
  d.slug=slugify(d.slug||d.name||d.sku);d.gallery_urls=gallery;d.design=String(d.design||'').trim();d.video_url=String(d.video_url||'').trim();d.gi=d.gi_status;
  const partner=partnerById(d.partner_id);d.weaver=partner?partner.name:(d.weaver||'');
  if(!d.partner_id)d.partner_id=null;
  if(p.id)Object.assign(p,d);else DB.products.unshift({id:'p'+Date.now(),reserved:0,sold:0,gi:'Pending verification',handloom_mark:'Pending',...d});
  audit((p.id?'Edited':'Added')+' product '+d.name);saveDB();pushProduct(p.id?p:DB.products[0]);$('#modal').hidden=true;render();};
}
function viewInventory(){
 return `<h2>Inventory — consignment stock held by partner</h2><div class="toolbar"><button class="small" id="inv-add-product">+ Add product</button>
 <button class="small" id="inv-adjust">+ Add stock adjustment</button>
 <button class="small" id="exp-inventory">Export CSV</button>
 <label class="small">Import CSV <input type="file" id="imp-inventory" accept=".csv" style="width:auto"></label></div>
 <p class="small muted">Import CSV columns: sku, stock (updates stock for matching SKUs; new SKUs are added as draft products with name/price if supplied).</p>
 ${table(['Picture','SKU','Piece','Stock','Reserved','Available','Sold','In weaving','Ready date','Held by','Alert','Adjust'],
 DB.products.map(p=>`<tr><td>${thumbHtml(p)}</td><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${p.stock}</td><td>${p.reserved||0}</td><td><b>${p.stock-(p.reserved||0)}</b></td><td>${p.sold||0}</td><td>${num(p.in_weaving_qty)}</td><td>${esc(p.ready_on||'—')}</td><td>${esc(p.weaver)}</td>
 <td>${p.stock<=DB.settings.low_stock?'<span class="tag bad">Low stock</span>':'<span class="tag ok">OK</span>'}</td>
 <td><button class="small" data-adj="${p.id}:1">+1</button> <button class="small" data-adj="${p.id}:-1">−1</button>${p.stock<=DB.settings.low_stock?` <button class="small" data-reorder="${esc(p.id)}">Place reorder</button>`:''}</td></tr>`),'No products yet — add your first piece')}
 <h3>Recent stock adjustments</h3>
 ${table(['Date','SKU','Piece','Change','Reason','Partner location','Stock after'],
 (DB.stock_adjustments||[]).slice(0,20).map(a=>`<tr><td>${esc(a.date)}</td><td>${esc(a.sku)}</td><td>${esc(a.product)}</td><td>${a.delta>0?'+':''}${a.delta}</td><td>${esc(a.reason)}</td><td>${esc(a.location)}</td><td>${a.stock_after}</td></tr>`),
 'No stock adjustments yet.')}`;
}
function stockAdjustmentForm(){
 if(!DB.products.length){alert('Add your first piece in Products before adjusting stock.');return}
 simpleForm('Add stock adjustment',
  `<label>Product<select name="product_id">${DB.products.map(p=>`<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.sku)}) — stock ${p.stock}</option>`).join('')}</select></label>
   <label>Quantity change (+ add / − remove)<input name="delta" type="number" step="1" value="1" required>
   <small class="hint">Example: 10 when pieces arrive from the society, −2 for damaged/returned pieces.</small></label>
   <label>Reason<select name="reason"><option>Stock received from partner</option><option>Stock count correction</option><option>Damaged / QC reject</option><option>Returned to partner</option><option>Customer return restocked</option><option>Other</option></select></label>
   <label>Partner location<input name="location" placeholder="e.g. Kuthampully Society"></label>`,d=>{
   const p=DB.products.find(x=>x.id===d.product_id);if(!p)return;
   const delta=Math.trunc(Number(d.delta)||0);
   if(!delta){alert('Enter a quantity change other than 0.');return}
   const applied=Math.max(delta,-num(p.stock)); // never below zero
   p.stock=num(p.stock)+applied;
   recordStockAdjustment(p,applied,d.reason,String(d.location||'').trim()||p.weaver);
   saveDB();pushProduct(p);$('#modal').hidden=true;render();});
}
function viewPipeline(){
 return `<h2>Order Pipeline</h2><h3>Exceptions</h3>${table(['Type','Detail'],exceptions().map(e=>`<tr><td>${esc(e[0])}</td><td>${esc(e[1])}</td></tr>`),'No exceptions — all clear.')}
 ${DB.orders.length?'':'<p class="muted">No orders yet.</p>'}<div class="kanban">${STAGES.map(st=>`<div class="col"><b>${st}</b> (${DB.orders.filter(o=>o.stage===st).length})
  ${DB.orders.filter(o=>o.stage===st).map(o=>`<div class="order"><b>${esc(o.no)}</b><br>${esc(o.product)}<br>${INR(orderMath(o).net)} · ${esc(o.payment)}<br><small>${esc(o.customer)} · ${esc(o.date)}${o.awb?'<br>AWB '+esc(o.awb):''}</small><br><button class="small" data-order="${o.id}">Open / advance</button></div>`).join('')}</div>`).join('')}</div>`;
}
function orderModal(o){
 const m=orderMath(o);
 modal(`<h3>${esc(o.no)} — ${esc(o.product)}</h3>
 <p>${esc(o.customer)} · ${esc(o.channel)} · ${esc(o.state)} · ${esc(o.date)}<br>Net ${INR(m.net)} (taxable ${INR(m.taxable)}, GST ${INR(m.gst)}) · CM1 ${INR(m.cm1)} · CM2 ${INR(m.cm2)}<br>
 Payment: ${esc(o.payment)} / ${esc(o.payment_status)} · Courier: ${esc(o.courier||'—')} · AWB: ${esc(o.awb||'—')}</p>
 <label>Stage<select id="o-stage">${STAGES.map(s=>`<option ${o.stage===s?'selected':''}>${s}</option>`).join('')}</select></label>
 <label>Courier<input id="o-courier" value="${esc(o.courier||'')}"></label>
 <label>AWB / tracking<input id="o-awb" value="${esc(o.awb||'')}"></label>
 <label>Payment status<select id="o-pay">${['Pending','Paid','Refunded'].map(s=>`<option ${o.payment_status===s?'selected':''}>${s}</option>`).join('')}</select></label>
 <button class="gold" id="o-save">Save order update</button>
 <h4>Timeline</h4><p class="small">Order placed ${esc(o.date)} → current stage: <b>${esc(o.stage)}</b></p>`);
 $('#o-save').onclick=()=>{o.stage=$('#o-stage').value;o.courier=$('#o-courier').value;o.awb=$('#o-awb').value;o.payment_status=$('#o-pay').value;
  audit(`Order ${o.no} → ${o.stage}`);saveDB();pushOrderStage(o);$('#modal').hidden=true;render();};
}
function viewOrders(){
 return `<h2>Orders</h2><div class="toolbar"><button class="small" id="add-order">+ Add order</button><button class="small" id="exp-orders">Export CSV</button></div>
 ${table(['Order','Date','Customer','Channel','Piece','Net','Payment','Stage','AWB',''],
 DB.orders.map(o=>`<tr><td>${esc(o.no)}</td><td>${esc(o.date)}</td><td>${esc(o.customer)}</td><td>${esc(o.channel)}</td><td>${esc(o.product)} ×${o.qty}</td><td>${INR(orderMath(o).net)}</td><td>${esc(o.payment)}/${esc(o.payment_status)}</td><td>${esc(o.stage)}</td><td>${esc(o.awb||'—')}</td><td><button class="small" data-order="${o.id}">Open</button> <button class="small" data-dispatch-order="${o.id}">QC / dispatch task</button></td></tr>`),'No orders yet.')}`;
}
function viewLedger(){
 const rows=DB.orders.map(o=>{const m=orderMath(o);return{o,m}});
 return `<h2>Sales Ledger</h2><div class="toolbar"><button class="small" id="exp-ledger">Export CSV</button></div>
 ${table(['Order','Date','Channel','Gross','Discount','Shipping','Taxable','GST','Net','Weaver cost','Fees','CM1','CM2','Payment','Settlement'],
 rows.map(({o,m})=>`<tr><td>${esc(o.no)}</td><td>${esc(o.date)}</td><td>${esc(o.channel)}</td><td>${INR(o.gross)}</td><td>${INR(o.discount)}</td><td>${INR(o.shipping)}</td><td>${INR(m.taxable)}</td><td>${INR(m.gst)}</td><td><b>${INR(m.net)}</b></td><td>${INR(o.weaver_cost)}</td><td>${INR(o.fees)}</td><td>${INR(m.cm1)}</td><td><b>${INR(m.cm2)}</b></td><td>${esc(o.payment_status)}</td><td>${DB.settlements.some(s=>s.order===o.no)?'Matched':'Pending'}</td></tr>`),'No sales yet — ledger is empty.')}
 <p><b>Totals:</b> Net ${INR(sum(rows,r=>r.m.net))} · GST ${INR(sum(rows,r=>r.m.gst))} · CM2 ${INR(sum(rows,r=>r.m.cm2))}</p>`;
}
function viewReport(){
 const by=(key)=>{const g={};DB.orders.forEach(o=>{g[o[key]]=(g[o[key]]||0)+orderMath(o).net});return Object.entries(g)};
 const aov=DB.orders.length?sum(DB.orders,o=>orderMath(o).net)/DB.orders.length:0;
 const cod=DB.orders.filter(o=>o.payment==='COD').length, ret=DB.orders.filter(o=>['Return','RTO'].includes(o.stage)).length;
 return `<h2>Sales Report</h2><div class="cards">
 <div class="card">AOV<b>${INR(aov)}</b></div><div class="card">COD share<b>${DB.orders.length?Math.round(cod/DB.orders.length*100):0}%</b>${cod} COD orders</div>
 <div class="card">Return / RTO rate<b>${DB.orders.length?Math.round(ret/DB.orders.length*100):0}%</b></div>
 <div class="card">Orders<b>${DB.orders.length}</b></div></div>
 <div class="grid2"><div><h3>By channel</h3>${table(['Channel','Sales'],by('channel').map(([k,v])=>`<tr><td>${esc(k)}</td><td>${INR(v)}</td></tr>`),'No sales yet.')}</div>
 <div><h3>By piece (top sellers)</h3>${table(['Piece','Sales'],by('product').sort((a,b)=>b[1]-a[1]).map(([k,v])=>`<tr><td>${esc(k)}</td><td>${INR(v)}</td></tr>`),'No sales yet.')}</div>
 <div><h3>Status funnel</h3>${table(['Stage','Orders'],STAGES.map(s=>[s,DB.orders.filter(o=>o.stage===s).length]).filter(([,n])=>n).map(([k,v])=>`<tr><td>${k}</td><td>${v}</td></tr>`),'No orders yet.')}</div>
 <div><h3>Slow movers (stock, no/low sales)</h3>${table(['Piece','Stock','Sold'],[...DB.products].sort((a,b)=>(a.sold||0)-(b.sold||0)).slice(0,5).map(p=>`<tr><td>${esc(p.name)}</td><td>${p.stock}</td><td>${p.sold||0}</td></tr>`),'No products yet — add your first piece')}</div></div>`;
}
function viewCollections(){
 const due=DB.orders.filter(o=>['Delivered','Return Window','Payout Due'].includes(o.stage));
 return `<h2>Collections & Weaver Payouts (T+${DB.settings.payout_days})</h2>
 <div class="cards"><div class="card">Received<b>${INR(sum(DB.payments,p=>p.amount))}</b></div>
 <div class="card">Pending<b>${INR(DB.orders.filter(o=>o.payment_status!=='Paid').reduce((t,o)=>t+orderMath(o).net,0))}</b></div>
 <div class="card">Payouts in window<b>${INR(sum(due,o=>o.weaver_cost))}</b>${due.length} orders</div></div>
 <h3>Payments</h3><div class="toolbar"><button class="small" id="add-payment">+ Record payment</button></div>${table(['Receipt','Order','Amount','Method','Date','Status'],DB.payments.map(p=>`<tr><td>${esc(p.ref||'—')}</td><td>${esc(p.order)}</td><td>${INR(p.amount)}</td><td>${esc(p.method)}</td><td>${esc(p.date)}</td><td>${esc(p.status)}</td></tr>`),'No payments received yet.')}
 <h3>Payout due calendar</h3>
 ${table(['Due date','Partner','Statement','Piece','Balance due','Status'],
  payoutDueCalendar().flatMap(g=>g.rows.map(({x,b})=>`<tr><td><b>${esc(g.due_on)}</b></td><td>${esc(partnerById(x.partner_id)?.name||'')}</td><td>${esc(x.statement_no||'—')}</td><td>${esc(x.piece_name||x.sku||'')}</td><td><b>${INR(b.balance)}</b></td><td>${esc(b.status)}</td></tr>`)),
  'No payout balances due.')}
 <p><b>Total balance due:</b> ${INR(sum(payoutDueCalendar(),g=>g.total))}</p>
 <h3>Payout queue</h3>${table(['Order','Stage','Weaver payout'],due.map(o=>`<tr><td>${esc(o.no)}</td><td>${esc(o.stage)}</td><td>${INR(o.weaver_cost)}</td></tr>`),'No payouts due.')}`;
}
function viewAccounting(){
 const sales=sum(DB.orders,o=>orderMath(o).taxable), gst=sum(DB.orders,o=>orderMath(o).gst);
 const cm2=sum(DB.orders,o=>orderMath(o).cm2), exp=sum(DB.expenses,e=>e.amount);
 return `<h2>Accounting</h2><div class="cards">
 <div class="card">Taxable sales (ex-GST)<b>${INR(sales)}</b></div><div class="card">GST collected<b>${INR(gst)}</b></div>
 <div class="card">CM2<b>${INR(cm2)}</b></div><div class="card">Expenses<b>${INR(exp)}</b></div>
 <div class="card">Profit estimate<b>${INR(cm2-exp)}</b>CM2 − expenses</div></div>
 <h3>Expenses</h3><div class="toolbar"><button class="small" id="add-expense">+ Add expense</button><button class="small" id="exp-acc">Export ledger CSV</button></div>
 ${table(['Voucher','Date','Head','Amount'],DB.expenses.map(e=>`<tr><td>${esc(e.no||'—')}</td><td>${esc(e.date)}</td><td>${esc(e.head)}</td><td>${INR(e.amount)}</td></tr>`),'No expenses recorded yet.')}
 <h3>Settings</h3><p>Margin floor ${DB.settings.margin_pct}% · GST ${DB.settings.gst_rate}% · Payout T+${DB.settings.payout_days} · Low stock ≤ ${DB.settings.low_stock}</p>`;
}
function amountWords(n){return INR(n)+' only (amount in words to be finalised with CA-approved format at launch)'}
function viewInvoices(){
 return `<h2>Invoicing & Billing</h2><div class="toolbar"><select id="inv-order">${DB.orders.length?DB.orders.map(o=>`<option value="${o.id}">${esc(o.no)} — ${esc(o.customer)}</option>`).join(''):'<option value="">No orders yet</option>'}</select>
 <select id="inv-type"><option>Tax Invoice</option><option>Quotation</option><option>Proforma</option><option>Credit Note</option><option>Debit Note</option><option>Delivery Challan</option><option>Weaver Payout Statement</option><option>Payment Receipt</option></select>
 <label>Document no.<input id="inv-no" value="${nextCode('invoice')}" autocomplete="off" spellcheck="false" style="width:170px"></label>
 <button class="small" id="gen-inv">Generate & print</button>
 <small class="hint">Document number is auto-generated per type (INV / QT / CN / DN / DC / PAY / RCPT) and editable; it must be unique.</small>
 <small class="field-error" id="inv-no-error" role="alert" hidden></small></div>
 ${table(['Invoice','Type','Order','Total','Date'],DB.invoices.map(i=>`<tr><td>${esc(i.no)}</td><td>${esc(i.type)}</td><td>${esc(i.order)}</td><td>${INR(i.total)}</td><td>${esc(i.date)}</td></tr>`),'No invoices yet.')}`;
}
function generateInvoice(){
 const o=DB.orders.find(x=>x.id===$('#inv-order').value); if(!o)return;
 const type=$('#inv-type').value,m=orderMath(o),kind=DOC_KIND[type]||'invoice';
 const noInput=$('#inv-no'); noInput.value=noInput.value.trim().toUpperCase();
 const no=noInput.value, err=$('#inv-no-error');
 if(!no||/\s/.test(no)||codeTaken(kind,no)){
  err.textContent=!no?'Document number is required.':/\s/.test(no)?'Document number cannot contain spaces.':`${no} is already used. Choose a different number — try ${nextCode(kind)}.`;
  err.hidden=false;noInput.focus();return}
 err.hidden=true; bumpCounter(no);
 const intra=['Kerala'].includes(o.state); // seller state placeholder — confirm with CA
 const taxRows=intra?`<tr><td>CGST ${(o.gst_rate/2)}%</td><td>${INR(m.gst/2)}</td></tr><tr><td>SGST ${(o.gst_rate/2)}%</td><td>${INR(m.gst/2)}</td></tr>`
                     :`<tr><td>IGST ${o.gst_rate}%</td><td>${INR(m.gst)}</td></tr>`;
 DB.invoices.unshift({no,type,order:o.no,total:m.net,date:new Date().toISOString().slice(0,10)});
 audit('Generated '+type+' '+no);saveDB();
 const w=window.open('','_blank');
 w.document.write(`<html><head><title>${esc(no)}</title><style>body{font-family:Georgia,serif;padding:40px;color:#2b1a12}h1{color:#4a0e18}table{width:100%;border-collapse:collapse}td,th{border:1px solid #c9a227;padding:8px;text-align:left}</style></head><body>
 <h1>Kamakshi Handlooms</h1><p>The Palace of Kasavu · Genuine Kuthampully handloom kasavu<br>Seller GSTIN: <b>[TO BE ADDED AFTER REGISTRATION]</b> · IRN: [e-invoice placeholder]</p>
 <h2>${esc(type)} ${esc(no)}</h2><p>Buyer: ${esc(o.customer)} (${esc(o.state)}) · Order ${esc(o.no)} · Date ${esc(o.date)}</p>
 <table><tr><th>Item</th><th>HSN*</th><th>Qty</th><th>Taxable</th></tr>
 <tr><td>${esc(o.product)}</td><td>[confirm HSN with CA]</td><td>${o.qty}</td><td>${INR(m.taxable)}</td></tr>${taxRows}
 <tr><td colspan="3"><b>Total</b></td><td><b>${INR(m.net)}</b></td></tr></table>
 <p>${esc(amountWords(m.net))}</p><p><small>*HSN, seller state, GSTIN and e-invoice applicability must be confirmed with your CA before live use. ${demo?'DEMO document — not a valid tax invoice.':''}</small></p>
 <script>window.print()<\/script></body></html>`);w.document.close();render();
}
function viewReconcile(){
 return `<h2>Settlement Reconciliation</h2><div class="toolbar"><button class="small" id="add-settle">+ Add settlement</button><button class="small" id="exp-settle">Export CSV</button>
 <label class="small">Import settlement CSV <input type="file" id="imp-settle" accept=".csv" style="width:auto"></label></div>
 ${table(['Ref','Date','Source','Order','Gross','Fees','GST on fees','TCS','Net credited','UTR','Status'],
 DB.settlements.map(s=>`<tr><td>${esc(s.ref||'—')}</td><td>${esc(s.date)}</td><td>${esc(s.source)}</td><td>${esc(s.order)}</td><td>${INR(s.gross)}</td><td>${INR(s.fees)}</td><td>${INR(s.gst_on_fees)}</td><td>${INR(s.tcs)}</td><td><b>${INR(s.net)}</b></td><td>${esc(s.utr||'—')}</td><td><span class="tag ${s.status==='Matched'?'ok':'warn'}">${esc(s.status)}</span></td></tr>`),'No settlements yet.')}
 <h3>Unmatched orders (no settlement yet)</h3>${table(['Order','Net','Payment'],DB.orders.filter(o=>!DB.settlements.some(s=>s.order===o.no)).map(o=>`<tr><td>${esc(o.no)}</td><td>${INR(orderMath(o).net)}</td><td>${esc(o.payment)}/${esc(o.payment_status)}</td></tr>`),'Nothing unmatched.')}`;
}
function viewWeaver(){
 return `<h2>Weaver / Society Ledger</h2><div class="toolbar"><button class="small" id="add-weaver">+ Add partner</button><button class="small" id="add-po">+ Add purchase order</button><button class="small" id="add-grn">+ Add GRN (goods received)</button></div>
 ${table(['Code','Partner','Type','Place','Terms','Balance due'],DB.weavers.map(w=>`<tr><td>${esc(w.code||'—')}</td><td>${esc(w.name)}</td><td>${esc(w.type)}</td><td>${esc(w.place)}</td><td>${esc(w.terms)}</td><td><b>${INR(w.balance_due)}</b></td></tr>`),'No weaver / society partners yet.')}
 <h3>Purchase orders</h3>${table(['PO','Supplier','Item','Amount','Status'],DB.purchase_orders.map(p=>`<tr><td>${esc(p.no)}</td><td>${esc(p.supplier)}</td><td>${esc(p.item)}</td><td>${INR(p.amount)}</td><td>${esc(p.status)}</td></tr>`),'No purchase orders yet.')}
 <h3>Goods received (GRN)</h3>${table(['GRN','Date','Against PO','Supplier','Item','Qty','QC'],(DB.grns||[]).map(g=>`<tr><td>${esc(g.no)}</td><td>${esc(g.date)}</td><td>${esc(g.po||'—')}</td><td>${esc(g.supplier)}</td><td>${esc(g.item)}</td><td>${esc(g.qty)}</td><td>${esc(g.qc)}</td></tr>`),'No goods received yet.')}`;
}
function viewGstReturns(){
 const gst=sum(DB.orders,o=>orderMath(o).gst);
 return `<h2>GST, Returns QC & Batch Traceability</h2>
 <div class="cards"><div class="card">Output GST (sales)<b>${INR(gst)}</b></div>
 <div class="card">Input GST / ITC<b>—</b>enter from supplier invoices</div>
 <div class="card">TCS in settlements<b>${INR(sum(DB.settlements,s=>s.tcs))}</b></div></div>
 <div class="toolbar"><button class="small" id="add-return">+ Add return / RTO</button><button class="small" id="add-batch">+ Add batch / lot</button></div>
 <h3>Returns / RTO QC</h3>${table(['Reference','Order','Reason','QC grade','Status'],DB.returns.map(r=>`<tr><td>${esc(r.ref||'—')}</td><td>${esc(r.order)}</td><td>${esc(r.reason)}</td><td>${esc(r.qc_grade)}</td><td>${esc(r.status)}</td></tr>`),'No returns yet.')}
 <h3>Batches / lots</h3>${table(['Batch code','Date','SKU','Supplier','Qty'],(DB.batches||[]).map(b=>`<tr><td>${esc(b.code)}</td><td>${esc(b.date)}</td><td>${esc(b.sku)}</td><td>${esc(b.supplier)}</td><td>${esc(b.qty)}</td></tr>`),'No batches yet.')}`;
}
function viewAudit(){
 return `<h2>Audit Log</h2>${table(['When','Actor','Action'],DB.audit.map(a=>`<tr><td>${esc(new Date(a.at).toLocaleString('en-IN'))}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td></tr>`),'No audit entries yet.')}`;
}
function viewSecurity(){
 return `<h2>Security</h2><div class="grid2">
 <div class="card"><b style="font-size:1.1rem">How this portal is protected</b><ul>
 <li>Email + password + <b>emailed one-time code</b> step-up (Neon Managed Auth TOTP MFA is roadmap-only; add Cloudflare Access in front for enforced MFA until it ships)</li>
 <li><b>Admin allowlist + partner logins</b> — admin sees everything; an invited weaver (partner_users) sees only their own pieces, stock and payouts</li>
 <li><b>Row Level Security</b> on every table; public/anon reads <i>only</i> published products</li>
 <li>Orders, ledger, margins, fees: admin-only, never public and never shown to weavers</li>
 <li>Weaver stock writes go through a checked RPC (stock / availability / photo only) with audit trail</li>
 <li>Reorder requests are partner-scoped: a weaver sees/responds only to their own; status updates go through a checked RPC, and only admin can mark Received (adds stock)</li>
 <li>No secrets in code — public Neon Auth/Data API URLs only; connection string &amp; database password never in browser</li>
 <li>Separate Neon project (isolated from FitBuddies/Ashvions)</li>
 <li>noindex/nofollow + robots disallow; unlinked subdomain</li>
 <li>30-minute idle auto-lock; append-only audit log</li></ul></div>
 <div class="card"><b style="font-size:1.1rem">Current mode</b><p>${demo?'<span class="tag warn">DEMO</span> config.js is empty, so empty demo data only, stored in this browser. Follow README to connect Neon and go live securely.':'<span class="tag ok">LIVE</span> Connected to Neon with RLS. Signed in as '+esc(user?.email||'')}</p>
 <p class="small muted">Backups: Neon free tier has up to 6-hour instant restore; export CSVs regularly and upgrade before real orders if longer history is needed. If a device is lost: change password and revoke sessions in Neon Console → Auth.</p></div></div>`;
}
/* ---------- admin: Partners (weaver logins) ---------- */
function inviteText(partner,login){
 return `Namaste ${partner?.name||''}, you are invited to Kamakshi Handlooms partner login.\n`+
 `Open: https://admin.kamakshihandlooms.com\n`+
 `Create your account with this exact email: ${login?.email||''}\n`+
 `Verify the emailed code, then sign in with your password + emailed code.\n`+
 `You can update stock for your pieces, respond to reorder requests, and see your payments / settlements (payout T+7 after delivery + return window).`;}
function viewPartners(){
 const updates=(DB.stock_adjustments||[]).filter(a=>a.partner_id||(a.actor&&a.actor!==(user?.email||''))).slice(0,20);
 return `<h2>Partners — Weaver / Society Logins</h2>
 <div class="toolbar"><button class="small" id="add-partner">+ Add partner</button>
 <button class="small" id="invite-partner">+ Invite weaver login</button>
 <button class="small" id="add-payout">+ Add payout / settlement</button>
 <button class="small" id="gen-payouts">Generate payouts from due orders</button></div>
 ${table(['Code','Partner','Place','Pieces','Login email','Login status','Actions'],
  (DB.weavers||[]).map(w=>{const login=partnerLoginFor(w.id);
   const pieces=DB.products.filter(p=>productBelongsTo(p,w.id)).length;
   return `<tr><td>${esc(w.code||'—')}</td><td><b>${esc(w.name)}</b><br><small>${esc(w.type||'')}</small></td>
   <td>${esc(w.place||'')}</td><td>${pieces}</td><td>${esc(login?.email||'—')}</td>
   <td>${login?`<span class="tag ${login.status==='disabled'?'bad':login.status==='active'?'ok':'warn'}">${esc(login.status)}</span>`:'<span class="tag warn">not invited</span>'}</td>
   <td><button class="small" data-invite="${esc(w.id)}">${login?'Edit login':'Invite'}</button>
   ${login?`<button class="small" data-copy-invite="${esc(w.id)}">Copy invite</button>
   <button class="small" data-toggle-login="${esc(w.id)}">${login.status==='disabled'?'Reactivate':'Disable'}</button>`:''}
   <button class="small" data-preview="${esc(w.id)}">Preview as weaver</button>
   <button class="small" data-bulk-reorder="${esc(w.id)}">Bulk reorder low stock</button></td></tr>`}),
  'No partners yet — add your first society / weaver.')}
 <h3>Payouts / settlements (all partners)</h3>
 ${table(['Statement','Partner','Order','Piece','Gross','Deductions','Net payable','Paid so far','Balance due','Due (T+7)','Final payment','Status',''],
  (DB.partner_payouts||[]).map(x=>{const b=payoutBreakup(x);
   return `<tr><td>${esc(x.statement_no||'—')}</td><td>${esc(partnerById(x.partner_id)?.name||'')}</td>
   <td>${esc(x.order_no||'—')}</td><td>${esc(x.piece_name||x.sku||'')}</td><td>${INR(b.gross)}</td>
   <td>${b.totalDeductions>0?'− '+INR(b.totalDeductions):'Nil'}</td><td><b>${INR(b.net)}</b></td>
   <td>${INR(b.paid)}</td><td><b>${INR(b.balance)}</b></td>
   <td>${esc(x.due_on||'—')}</td>
   <td>${b.fullyPaid?INR(b.finalAmount)+(b.finalOn?'<br><small>'+esc(b.finalOn)+(b.finalMethod?' · '+esc(b.finalMethod):'')+(b.finalReference?' · Ref '+esc(b.finalReference):'')+'</small>':''):INR(b.balance)+' due'}</td>
   <td><span class="tag ${b.status==='Paid'?'ok':b.status==='Due'||b.status==='Partially paid'?'warn':'bad'}">${esc(b.status)}</span></td>
   <td><button class="small" data-edit-payout="${esc(x.id)}">Edit breakup</button>
   ${b.balance>0?`<button class="small" data-record-payment="${esc(x.id)}">Record payment</button>`:''}</td></tr>`}),
  'No payout statements yet.')}
 <h3>Weaver stock updates (audit)</h3>
 ${table(['Date','Partner','SKU','Piece','Change','Stock after','By','Reason'],
  updates.map(a=>`<tr><td>${esc(a.date||'')}</td><td>${esc(partnerById(a.partner_id)?.name||a.location||'')}</td>
   <td>${esc(a.sku||'')}</td><td>${esc(a.product||'')}</td><td>${a.delta>0?'+':''}${a.delta}</td>
   <td>${a.stock_after??''}</td><td>${esc(a.actor||'')}</td><td>${esc(a.reason||'')}</td></tr>`),
  'No weaver stock updates yet.')}`;}
function partnerForm(){
 simpleForm('Add partner',codeField('Partner code','weaver')+
  `<label>Name<input name="name" required></label>
   <label>Type<select name="type"><option>Society</option><option>Weaver</option><option>Supplier</option></select></label>
   <label>Place<input name="place" required></label>
   <label>Phone<input name="phone"></label><label>Contact email<input name="email" type="email"></label>
   <label>Terms<input name="terms" value="Consignment · payout T+7" required></label>`,d=>{
  const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
  const w={id:'w'+Date.now(),code,name:d.name,type:d.type,place:d.place,phone:d.phone||'',email:d.email||'',terms:d.terms,balance_due:0};
  DB.weavers.unshift(w);audit('Added partner '+code+' '+d.name);saveDB();pushWeaver(w);
  $('#modal').hidden=true;render();});
 var wire=wireCode('weaver');}
function inviteForm(partnerId){
 if(!(DB.weavers||[]).length){alert('Add a partner first, then invite their login.');return}
 const existing=partnerId?partnerLoginFor(partnerId):null;
 simpleForm(existing?'Edit weaver login':'Invite weaver login',
  `<label>Partner<select name="partner_id">${DB.weavers.map(w=>`<option value="${esc(w.id)}" ${String(partnerId||'')===String(w.id)?'selected':''}>${esc(w.name)}${w.code?' ('+esc(w.code)+')':''}</option>`).join('')}</select></label>
   <label>Login email<input name="email" type="email" required value="${esc(existing?.email||'')}" placeholder="weaver@example.com">
   <small class="hint">The weaver must create their account with exactly this email. Access is scoped to this partner only.</small></label>
   <label>Display name<input name="display_name" value="${esc(existing?.display_name||'')}"></label>
   <label>Status<select name="status">${['invited','active','disabled'].map(s=>`<option ${existing?.status===s?'selected':''}>${s}</option>`).join('')}</select></label>`,d=>{
  const email=String(d.email||'').trim().toLowerCase();
  const clash=(DB.partner_users||[]).find(x=>x.email===email&&String(x.partner_id)!==String(d.partner_id));
  if(clash){alert('That email is already linked to another partner.');return}
  DB.partner_users=DB.partner_users||[];
  let login=DB.partner_users.find(x=>x.email===email);
  if(login)Object.assign(login,{partner_id:d.partner_id,display_name:d.display_name,status:d.status});
  else{login={email,partner_id:d.partner_id,display_name:d.display_name,status:d.status||'invited'};DB.partner_users.unshift(login)}
  audit('Weaver login '+(existing?'updated':'invited')+': '+email+' -> '+(partnerById(d.partner_id)?.name||d.partner_id));
  saveDB();pushPartnerUser(login);$('#modal').hidden=true;render();
  modal(`<h3>Invite ready</h3><p>Send this to the weaver (WhatsApp / email):</p>
   <textarea id="invite-text" rows="7" readonly>${esc(inviteText(partnerById(d.partner_id),login))}</textarea>
   <button class="gold" id="copy-invite-btn">Copy invite</button>`);
  $('#copy-invite-btn').onclick=()=>{const t=$('#invite-text');t.select();
   if(navigator.clipboard)navigator.clipboard.writeText(t.value);else document.execCommand('copy');
   $('#copy-invite-btn').textContent='Copied';};});}
function payoutForm(existing){
 if(!(DB.weavers||[]).length){alert('Add a partner first.');return}
 const x=existing||{}, b=existing?payoutBreakup(x):null;
 const val=(v,d='')=>esc(v===null||v===undefined||v===''?d:v);
 simpleForm(existing?'Edit payout breakup':'Add payout / settlement',
  (existing?`<label>Statement number<input name="code" id="f-code" value="${val(x.statement_no)}" required autocomplete="off" spellcheck="false">
   <small class="hint">Auto-generated originally — edit only to correct it; must stay unique.</small>
   <small class="field-error" id="f-code-error" role="alert" hidden></small></label>`
   :codeField('Statement number','payout'))+
  `<label>Partner<select name="partner_id">${DB.weavers.map(w=>`<option value="${esc(w.id)}" ${String(x.partner_id||'')===String(w.id)?'selected':''}>${esc(w.name)}</option>`).join('')}</select></label>
   <label>Order no.<input name="order_no" value="${val(x.order_no)}"></label><label>SKU<input name="sku" value="${val(x.sku)}"></label>
   <label>Piece<input name="piece_name" value="${val(x.piece_name)}"></label>
   <label>Qty<input name="qty" type="number" min="1" value="${val(x.qty,1)}"></label>
   <h4>Payment breakup (shown to the weaver — no margin/fees)</h4>
   <label>Gross piece value ₹<input name="gross_amount" type="number" min="0" step="0.01" required value="${b?b.gross:''}">
   <small class="hint">Partner's piece value before deductions — not the customer sale price.</small></label>
   <label>Less: Return / RTO ₹<input name="deduction_return_rto" type="number" min="0" step="0.01" value="${b?b.return_rto:0}"></label>
   <label>Less: Damage / QC ₹<input name="deduction_damage_qc" type="number" min="0" step="0.01" value="${b?b.damage_qc:0}"></label>
   <label>Less: Advance adjusted ₹<input name="deduction_advance" type="number" min="0" step="0.01" value="${b?b.advance:0}"></label>
   <label>Less: TDS ₹<input name="deduction_tds" type="number" min="0" step="0.01" value="${b?b.tds:0}"></label>
   <label>Paid so far ₹<input name="paid_amount" type="number" min="0" step="0.01" value="${b?b.paid:0}"></label>
   <label>Due date (T+7)<input name="due_on" type="date" value="${val(x.due_on,today())}"></label>
   <label>Status<select name="status">${['Upcoming','Due','Partially paid','Paid','On hold'].map(st=>`<option ${b&&b.status===st?'selected':(!b&&st==='Due'?'selected':'')}>${st}</option>`).join('')}</select>
   <small class="hint">Paid / Partially paid are also set automatically from paid so far vs net payable.</small></label>
   <h4>Final payment (when fully paid)</h4>
   <label>Final payment amount ₹<input name="final_payment_amount" type="number" min="0" step="0.01" value="${b&&b.finalAmount?b.finalAmount:''}"></label>
   <label>Final payment date<input name="final_payment_on" type="date" value="${val(b?b.finalOn:'')}"></label>
   <label>Final payment method<select name="final_payment_method"><option value="">—</option>${PAYMENT_METHODS.map(m=>`<option ${b&&b.finalMethod===m?'selected':''}>${m}</option>`).join('')}</select></label>
   <label>Final payment reference<input name="final_payment_reference" value="${val(b?b.finalReference:'')}">
   <small class="hint">Safe reference only (UPI/bank reference or last digits) — never a full account number. The weaver sees this.</small></label>`,d=>{
  const code=wire.value();
  if(existing){if(!code||/\s/.test(code)){alert('Statement number is required, without spaces.');return}
   const clash=(DB.partner_payouts||[]).some(y=>String(y.id)!==String(x.id)&&String(y.statement_no||'').toLowerCase()===code.toLowerCase());
   if(clash){alert(code+' is already used by another payout statement.');return}}
  else{if(!wire.check()){$('#f-code').focus();return}bumpCounter(code)}
  const gross=Number(d.gross_amount)||0;
  const deductions=['deduction_return_rto','deduction_damage_qc','deduction_advance','deduction_tds']
   .reduce((t,k)=>t+(Number(d[k])||0),0);
  if(deductions>gross){alert('Deductions ('+INR(deductions)+') cannot exceed gross piece value ('+INR(gross)+').');return}
  const net=gross-deductions, paid=Number(d.paid_amount)||0;
  if(paid>net){alert('Paid so far ('+INR(paid)+') cannot exceed net payable ('+INR(net)+').');return}
  const row=applyBreakup({...(existing||{}),id:existing?x.id:'pp'+Date.now(),statement_no:code,
   partner_id:d.partner_id,order_no:d.order_no||'',sku:d.sku||'',piece_name:d.piece_name||'',
   qty:Math.max(1,Number(d.qty)||1),gross_amount:gross,
   deduction_return_rto:Number(d.deduction_return_rto)||0,deduction_damage_qc:Number(d.deduction_damage_qc)||0,
   deduction_advance:Number(d.deduction_advance)||0,deduction_tds:Number(d.deduction_tds)||0,
   paid_amount:paid,due_on:d.due_on||'',status:d.status,
   final_payment_amount:Number(d.final_payment_amount)||0,final_payment_on:d.final_payment_on||'',
   final_payment_method:d.final_payment_method||'',final_payment_reference:d.final_payment_reference||'',
   paid_on:d.final_payment_on||x.paid_on||'',reference:d.final_payment_reference||''});
  DB.partner_payouts=DB.partner_payouts||[];
  if(!existing)DB.partner_payouts.unshift(row);
  else Object.assign(x,row);
  audit('Payout statement '+code+' net '+INR(row.amount)+' balance '+INR(row.balance_due)+' -> '+(partnerById(d.partner_id)?.name||''));
  saveDB();pushPayout(row);$('#modal').hidden=true;render();});
 var wire=existing?{value(){const i=$('#f-code');i.value=i.value.trim().toUpperCase();return i.value},check:()=>true}
  :wireCode('payout');}
function recordPaymentForm(row){
 if(!row)return;const b=payoutBreakup(row);
 if(b.balance<=0){alert('This payout is already fully paid.');return}
 simpleForm('Record payment — '+(row.statement_no||row.order_no||''),
  `<p class="muted">Net payable ${INR(b.net)} · Paid so far ${INR(b.paid)} · <b>Balance due ${INR(b.balance)}</b>${row.due_on?' · Due '+esc(row.due_on)+' (T+7)':''}</p>
   <label>Payment amount ₹<input name="pay_amount" type="number" min="0.01" step="0.01" required value="${b.balance}">
   <small class="hint">Paying the full balance records this as the final payment.</small></label>
   <label>Payment date<input name="pay_on" type="date" required value="${today()}"></label>
   <label>Method<select name="pay_method">${PAYMENT_METHODS.map(m=>`<option>${m}</option>`).join('')}</select></label>
   <label>Reference<input name="pay_reference">
   <small class="hint">Safe reference only (UPI/bank reference or last digits) — the weaver sees this.</small></label>`,d=>{
  const amt=Number(d.pay_amount)||0;
  if(amt<=0||amt>b.balance){alert('Payment must be between ₹1 and the balance due '+INR(b.balance)+'.');return}
  row.paid_amount=b.paid+amt;
  row.last_payment_amount=amt;row.last_payment_on=d.pay_on||today();
  row.last_payment_method=d.pay_method||'';row.last_payment_reference=d.pay_reference||'';
  if(amt>=b.balance){row.final_payment_amount=amt;row.final_payment_on=d.pay_on||today();
   row.final_payment_method=d.pay_method||'';row.final_payment_reference=d.pay_reference||'';
   row.paid_on=row.final_payment_on;row.reference=row.final_payment_reference;}
  applyBreakup(row);
  audit('Payout payment '+(row.statement_no||row.order_no)+' '+INR(amt)+' · balance '+INR(row.balance_due));
  saveDB();pushPayout(row);$('#modal').hidden=true;render();});}
function generatePayouts(){
 const due=DB.orders.filter(o=>['Payout Due','Delivered','Return Window'].includes(o.stage));
 let made=0;DB.partner_payouts=DB.partner_payouts||[];
 due.forEach(o=>{const prod=DB.products.find(p=>p.name===o.product||p.sku===o.sku);
  const pid=prod?partnerIdForProduct(prod):null;if(!pid)return;
  if(DB.partner_payouts.some(x=>String(x.partner_id)===String(pid)&&x.order_no===o.no))return;
  const code=nextCode('payout');bumpCounter(code);
  const row={id:'pp'+Date.now()+Math.random(),statement_no:code,partner_id:pid,order_no:o.no,
   sku:prod.sku||'',piece_name:o.product||prod.name||'',qty:o.qty||1,amount:num(o.weaver_cost),gross_amount:num(o.weaver_cost),paid_amount:0,
   due_on:today(),paid_on:'',status:'Due'};
  DB.partner_payouts.unshift(row);pushPayout(row);made++;});
 audit('Generated '+made+' payout statements from due orders');saveDB();render();
 alert(made?made+' payout statement(s) created.':'No new payout-due orders with a linked partner.');}

/* ---------- weaver restricted views ---------- */
function previewBanner(){return previewingPartner?
 `<div class="banner">Previewing as ${esc(currentPartner?.name||'weaver')} — this is exactly what they see.
  <button class="small" id="exit-preview">Back to admin</button></div>`:''}
function viewMyPieces(){
 const pieces=myProducts();
 return `<h2>My Pieces</h2>${previewBanner()}
 <div class="cards">
  <div class="card">My pieces<b>${pieces.length}</b></div>
  <div class="card">Pieces in stock<b>${sum(pieces,p=>p.stock)}</b></div>
  <div class="card">Low stock<b>${pieces.filter(p=>num(p.stock)<=DB.settings.low_stock).length}</b>at or below ${DB.settings.low_stock}</div>
  <div class="card">In weaving<b>${sum(pieces,p=>p.in_weaving_qty)}</b>pieces being made</div>
 </div>
 ${announcementBoardHtml()}
 ${table(['Picture','SKU','Piece','Stock','Reserved','Available','In weaving','Ready date','Availability','Status',''],
  pieces.map(p=>`<tr><td>${thumbHtml(p)}</td><td>${esc(p.sku)}</td>
   <td><b>${esc(p.name)}</b><br><small>${esc(p.weave||'')} · ${esc(p.colour||'')}</small></td>
   <td><b>${num(p.stock)}</b></td><td>${num(p.reserved)}</td><td>${num(p.stock)-num(p.reserved)}</td><td>${num(p.in_weaving_qty)}</td><td>${esc(p.ready_on||'—')}</td>
   <td>${p.weaver_available===false||num(p.stock)<=0?'<span class="tag bad">Not available</span>':'<span class="tag ok">Available</span>'}</td>
   <td>${esc(p.status||'')}</td>
   <td><button class="small" data-my-edit="${esc(p.id)}">Update stock / readiness / photo</button></td></tr>`),
  'No pieces linked to you yet — Kamakshi Handlooms will link your pieces here.')}`;}
function myPieceForm(p){
 if(!p||!productBelongsTo(p,currentPartnerId))return;
 modal(`<h3>${esc(p.name)}</h3><p class="muted">${esc(p.sku)} · ${esc(p.weave||'')}</p>
 <form id="mpf">
  <label>Stock quantity<input name="stock" type="number" min="0" step="1" value="${num(p.stock)}" required></label>
  <label><input type="checkbox" name="available" ${p.weaver_available===false?'':'checked'} style="width:auto"> Available for orders</label>
  <label>Pieces in weaving now<input name="in_weaving_qty" type="number" min="0" step="1" value="${num(p.in_weaving_qty)}">
  <small class="hint">Readiness for Kamakshi Handlooms: how many of this piece are on the loom / being finished.</small></label>
  <label>Expected ready date<input name="ready_on" type="date" value="${esc(p.ready_on||'')}"></label>
  <div class="pic-field"><span class="pic-label">Piece picture</span>
   <div id="mp-preview">${productImage(p)?`<img class="pic-preview" src="${esc(productImage(p))}" alt="Piece picture">`:'<span class="muted">No picture yet</span>'}</div>
   <label>Upload picture<input type="file" id="mp-file" accept="image/*"></label>
   <small class="field-error" id="mp-pic-error" role="alert" hidden></small></div>
  <button class="gold">Save stock update</button></form>`);
 let uploaded='';
 $('#mp-file').addEventListener('change',async e=>{
  const file=e.target.files&&e.target.files[0];if(!file)return;
  try{uploaded=await compressImageFile(file);
   $('#mp-preview').innerHTML=`<img class="pic-preview" src="${esc(uploaded)}" alt="Piece picture">`;}
  catch(err){const el=$('#mp-pic-error');el.textContent=err.message||'Picture upload failed.';el.hidden=false}});
 $('#mpf').onsubmit=async e=>{e.preventDefault();
  const f=new FormData(e.target);
  const stock=Math.max(0,Math.trunc(Number(f.get('stock'))||0));
  const available=f.has('available')&&stock>0;
  const delta=stock-num(p.stock);
  p.stock=stock;p.weaver_available=available;p.in_weaving_qty=Math.max(0,Math.trunc(Number(f.get('in_weaving_qty'))||0));p.ready_on=f.get('ready_on')||'';
  if(uploaded)p.photo_url=uploaded;
  recordStockAdjustment(p,delta,'Weaver stock update · readiness '+p.in_weaving_qty+' in weaving'+(p.ready_on?' ready '+p.ready_on:''),currentPartner?.name||p.weaver);
  saveDB();$('#modal').hidden=true;render();
  await pushWeaverStock(p,uploaded||null);};}
function viewMyPayments(){
 const rows=myPayouts().map(x=>({x,b:payoutBreakup(x)}));
 const totalEarned=sum(rows,r=>r.b.net);
 const totalPaid=sum(rows,r=>r.b.paid);
 const balanceDue=sum(rows,r=>r.b.balance);
 const open=rows.filter(r=>r.b.balance>0)
  .sort((a,c)=>String(a.x.due_on||'9999').localeCompare(String(c.x.due_on||'9999')));
 const next=open[0];
 const statements=[...new Set(rows.map(r=>r.x.statement_no).filter(Boolean))];
 return `<h2>My Payments & Settlements</h2>${previewBanner()}
 <div class="cards">
  <div class="card">Total earned<b>${INR(totalEarned)}</b>net payable, all statements</div>
  <div class="card">Paid to you<b>${INR(totalPaid)}</b>${rows.filter(r=>r.b.paid>0).length} statement(s) with payment</div>
  <div class="card">Balance due to you<b>${INR(balanceDue)}</b>${open.length} statement(s) open</div>
  <div class="card">Next final payment<b>${next?INR(next.b.balance):'—'}</b>${next?(next.x.due_on?'by '+esc(next.x.due_on)+' (T+'+DB.settings.payout_days+')':'after delivery + return window')+(next.x.statement_no?' · '+esc(next.x.statement_no):''):'nothing pending'}</div>
 </div>
 <h3>Payout statements — payment breakup</h3>
 ${rows.length?`<div class="grid2">${rows.map(({x,b})=>`<div class="card">
   <b style="font-size:1.05rem">${esc(x.statement_no||x.order_no||'Payout')}</b>
   <p>${esc(x.piece_name||x.sku||'')}${x.order_no?' · Order '+esc(x.order_no):''}${x.sku?' · '+esc(x.sku):''} · Qty ${x.qty||1}
   <span class="tag ${b.status==='Paid'?'ok':b.status==='Due'||b.status==='Partially paid'?'warn':'bad'}">${esc(b.status)}</span></p>
   ${breakupLines(x)}</div>`).join('')}</div>`
  :'<p class="muted">No settlements yet — your first payout will appear here after delivery + return window.</p>'}
 <h3>Statement summary</h3>
 ${table(['Statement','Orders','Net payable','Paid so far','Balance due','Status'],
  statements.map(no=>{const g=rows.filter(r=>r.x.statement_no===no);
   return `<tr><td>${esc(no)}</td><td>${g.length}</td><td><b>${INR(sum(g,r=>r.b.net))}</b></td>
   <td>${INR(sum(g,r=>r.b.paid))}</td><td><b>${INR(sum(g,r=>r.b.balance))}</b></td>
   <td>${esc([...new Set(g.map(r=>r.b.status))].join(', '))}</td></tr>`}),
  'No payout statements yet.')}
 <h3>Settlement status</h3>
 ${table(['Order','Settlement date','Status'],
  mySettlements().map(x=>`<tr><td>${esc(x.order||x.order_no||'—')}</td><td>${esc(x.date||x.settled_on||'—')}</td><td>${esc(x.status||'')}</td></tr>`),
  'No settlement records yet.')}`;}
function viewMyProfile(){
 const login=(DB.partner_users||[]).find(x=>String(x.partner_id)===String(currentPartnerId));
 return `<h2>My Profile</h2>${previewBanner()}
 <div class="grid2"><div class="card"><b style="font-size:1.1rem">${esc(currentPartner?.name||'Partner')}</b>
 <p>${esc(currentPartner?.type||'')} · ${esc(currentPartner?.place||'')}</p>
 <p>Partner code: ${esc(currentPartner?.code||'—')}<br>Terms: ${esc(currentPartner?.terms||'Consignment · payout T+7')}</p>
 <p>Login email: ${esc(login?.email||user?.email||'')}</p></div>
 <div class="card"><b style="font-size:1.1rem">Display name</b>
 <form id="profile-form"><label>Name shown in portal<input name="display_name" value="${esc(login?.display_name||'')}"></label>
 <button class="gold">Save profile</button></form>
 <p class="small muted">For bank details, address or terms changes, contact Kamakshi Handlooms directly — those are kept admin-only for your security.</p></div></div>`;}


/* ---------- admin: Reorders + practical ops hub ---------- */
let qcPhotoDraft={};
function reorderForm(product){
 if(!(DB.weavers||[]).length){alert('Add a partner first in Partners, then place a reorder.');return}
 const p=product||lowStockProducts()[0]||DB.products[0];
 if(!p){alert('Add a product first.');return}
 const open=openReorderFor(p.id);
 simpleForm('Place reorder request',
  `<label>Piece<select name="product_id" id="ro-product">${DB.products.map(x=>`<option value="${esc(x.id)}" ${String(x.id)===String(p.id)?'selected':''}>${esc(x.name)} (${esc(x.sku)}) — stock ${num(x.stock)}${num(x.stock)<=DB.settings.low_stock?' · LOW':''}</option>`).join('')}</select></label>
   <label>Weaver / society<select name="partner_id" id="ro-partner">${DB.weavers.map(w=>`<option value="${esc(w.id)}" ${String(partnerIdForProduct(p)||'')===String(w.id)?'selected':''}>${esc(w.name)}</option>`).join('')}</select></label>
   ${open?`<p class="banner">Open reorder already exists for this piece: ${esc(open.code)} · ${open.qty} pcs · ${esc(open.status)}. Placing another is allowed if you need more.</p>`:''}
   <label>Quantity needed<input name="qty" type="number" min="1" step="1" required value="${suggestedReorderQty(p)}">
   <small class="hint">Suggested from low-stock threshold (${DB.settings.low_stock}) — edit freely.</small></label>
   <label>Needed-by date<input name="needed_by" type="date" required value="${today()}"></label>
   <label>Priority<select name="priority">${REORDER_PRIORITIES.map(x=>`<option>${x}</option>`).join('')}</select></label>
   <label>Note for weaver<textarea name="note" rows="3" placeholder="Colour, border, packing, QC photo needed before dispatch…"></textarea></label>`,d=>{
  const prod=DB.products.find(x=>x.id===d.product_id);
  if(!prod||!d.partner_id){alert('Choose piece and partner.');return}
  if(Number(d.qty)<1){alert('Quantity must be at least 1.');return}
  const row=createReorder({product:prod,partner_id:d.partner_id,qty:d.qty,needed_by:d.needed_by,note:d.note,priority:d.priority});
  $('#modal').hidden=true;tab='Reorders';render();
  alert('Reorder '+row.code+' placed — it now shows in the weaver login.');});
 const sel=$('#ro-product');
 if(sel)sel.onchange=()=>{const prod=DB.products.find(x=>x.id===sel.value);
  const pid=prod?partnerIdForProduct(prod):null;
  if(pid&&$('#ro-partner'))$('#ro-partner').value=pid;};}
function bulkReorderForm(partnerId){
 if(!(DB.weavers||[]).length){alert('Add a partner first.');return}
 const lowFor=pid=>lowStockProducts().filter(p=>productBelongsTo(p,pid)&&!openReorderFor(p.id));
 simpleForm('Bulk reorder — low stock for one partner',
  `<label>Weaver / society<select name="partner_id" id="bulk-partner">${DB.weavers.map(w=>`<option value="${esc(w.id)}" ${String(partnerId||'')===String(w.id)?'selected':''}>${esc(w.name)} — ${lowFor(w.id).length} low piece(s) without open reorder</option>`).join('')}</select></label>
   <div id="bulk-list" class="small"></div>
   <label>Quantity per piece<input name="qty" type="number" min="1" step="1" required value="10"></label>
   <label>Needed-by date<input name="needed_by" type="date" required value="${today()}"></label>
   <label>Priority<select name="priority">${REORDER_PRIORITIES.map(x=>`<option>${x}</option>`).join('')}</select></label>
   <label>Note for weaver<textarea name="note" rows="2"></textarea></label>`,d=>{
  const pieces=lowFor(d.partner_id);
  if(!pieces.length){alert('No low-stock pieces without an open reorder for this partner.');return}
  const codes=pieces.map(prod=>createReorder({product:prod,partner_id:d.partner_id,qty:d.qty,needed_by:d.needed_by,note:d.note,priority:d.priority}).code);
  $('#modal').hidden=true;tab='Reorders';render();
  alert(codes.length+' reorder request(s) placed: '+codes.join(', '));});
 const show=()=>{const pieces=lowFor($('#bulk-partner').value);
  $('#bulk-list').innerHTML=pieces.length?'<b>Will request:</b> '+pieces.map(p=>esc(p.name)+' (stock '+num(p.stock)+')').join(', ')
   :'No low-stock pieces without an open reorder for this partner.';};
 $('#bulk-partner').onchange=show;show();}
function announcementForm(){
 simpleForm('Post announcement / notice',
  `<label>For<select name="partner_id"><option value="">All weavers</option>${DB.weavers.map(w=>`<option value="${esc(w.id)}">${esc(w.name)} only</option>`).join('')}</select></label>
   <label>Title<input name="title" required placeholder="e.g. Onam dispatch cut-off"></label>
   <label>Message<textarea name="body" rows="4" required></textarea></label>
   <label>Priority<select name="priority">${REORDER_PRIORITIES.map(x=>`<option>${x}</option>`).join('')}</select></label>
   <label>Show until (optional)<input name="expires_on" type="date"></label>`,d=>{
  const code=nextCode('announcement');bumpCounter(code);
  const row={id:'notice'+Date.now(),code,partner_id:d.partner_id||null,title:d.title,body:d.body,
   priority:d.priority,expires_on:d.expires_on||'',active:true,date:today(),created_at:new Date().toISOString(),created_by:user?.email||'demo'};
  DB.partner_announcements=DB.partner_announcements||[];DB.partner_announcements.unshift(row);
  audit('Announcement '+code+' posted: '+d.title);saveDB();pushOpsRow('partner_announcements',row);
  $('#modal').hidden=true;render();});}
function dispatchTaskForm(order){
 if(!(DB.weavers||[]).length){alert('Add a partner first.');return}
 const prod=order?DB.products.find(p=>p.name===order.product||p.sku===order.sku):null;
 simpleForm('QC / dispatch task for weaver',
  `<label>Weaver / society<select name="partner_id">${DB.weavers.map(w=>`<option value="${esc(w.id)}" ${prod&&String(partnerIdForProduct(prod)||'')===String(w.id)?'selected':''}>${esc(w.name)}</option>`).join('')}</select></label>
   <label>Order no. (optional)<input name="order_no" value="${esc(order?.no||'')}"></label>
   <label>Piece<input name="piece_name" required value="${esc(order?.product||prod?.name||'')}"></label>
   <label>SKU<input name="sku" value="${esc(prod?.sku||'')}"></label>
   <label>Qty<input name="qty" type="number" min="1" value="${order?.qty||1}" required></label>
   <label>Expected dispatch date<input name="expected_dispatch_on" type="date" value="${today()}"></label>
   <label>Note<textarea name="note" rows="2" placeholder="Upload QC photo before dispatch…"></textarea></label>`,d=>{
  const code=nextCode('dispatch');bumpCounter(code);
  const row={id:'dsp'+Date.now(),code,partner_id:d.partner_id,order_no:d.order_no||'',piece_name:d.piece_name,
   sku:d.sku||'',qty:Math.max(1,Number(d.qty)||1),expected_dispatch_on:d.expected_dispatch_on||'',
   note:d.note||'',status:'QC pending',qc_photo_url:'',date:today(),created_at:new Date().toISOString()};
  DB.dispatch_tasks=DB.dispatch_tasks||[];DB.dispatch_tasks.unshift(row);
  audit('Dispatch/QC task '+code+' created for '+(partnerById(d.partner_id)?.name||''));saveDB();pushOpsRow('dispatch_tasks',row);
  $('#modal').hidden=true;tab='Reorders';render();});}
function partnerReturnForm(){
 if(!(DB.weavers||[]).length){alert('Add a partner first.');return}
 simpleForm('Return to weaver — tracking',
  `<label>Weaver / society<select name="partner_id">${DB.weavers.map(w=>`<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></label>
   <label>Piece<input name="piece_name" required></label><label>SKU<input name="sku"></label>
   <label>Qty<input name="qty" type="number" min="1" value="1" required></label>
   <label>Reason<select name="reason"><option>Customer return</option><option>QC reject</option><option>Damage</option><option>Wrong piece sent</option><option>Other</option></select></label>
   <label>Tracking reference<input name="tracking_ref" placeholder="Courier / AWB (safe reference)"></label>
   <label>Sent-back date<input name="sent_on" type="date" value="${today()}"></label>
   <label>Note<textarea name="note" rows="2"></textarea></label>`,d=>{
  const code=nextCode('partner_return');bumpCounter(code);
  const row={id:'rtw'+Date.now(),code,partner_id:d.partner_id,piece_name:d.piece_name,sku:d.sku||'',
   qty:Math.max(1,Number(d.qty)||1),reason:d.reason,tracking_ref:d.tracking_ref||'',sent_on:d.sent_on||today(),
   note:d.note||'',status:'Sent back',received_on:'',qc_note:'',date:today(),created_at:new Date().toISOString()};
  DB.partner_returns=DB.partner_returns||[];DB.partner_returns.unshift(row);
  audit('Return to weaver '+code+' sent: '+row.qty+' × '+row.piece_name);saveDB();pushOpsRow('partner_returns',row);
  $('#modal').hidden=true;render();});}
function viewReorders(){
 const low=lowStockProducts(), reqs=DB.reorder_requests||[];
 const open=reqs.filter(r=>REORDER_OPEN.includes(r.status));
 const overdue=open.filter(r=>r.needed_by&&r.needed_by<today());
 return `<h2>Reorders & Weaver Ops</h2>
 <div class="cards">
  <div class="card">Low-stock alerts<b>${low.length}</b>stock ≤ ${DB.settings.low_stock}</div>
  <div class="card">Open reorders<b>${open.length}</b>${reqs.filter(r=>r.status==='Requested').length} awaiting weaver</div>
  <div class="card">Overdue reorders<b>${overdue.length}</b>past needed-by date</div>
  <div class="card">Dispatch / QC open<b>${(DB.dispatch_tasks||[]).filter(x=>!['Dispatched','Cancelled'].includes(x.status)).length}</b></div>
  <div class="card">Returns to weaver open<b>${(DB.partner_returns||[]).filter(x=>!['Closed','Cancelled'].includes(x.status)).length}</b></div>
  <div class="card">Payout balance due<b>${INR(sum(payoutDueCalendar(),g=>g.total))}</b>see calendar below</div>
 </div>
 <div class="toolbar"><button class="small" id="place-reorder">+ Place reorder</button>
 <button class="small" id="bulk-reorder">Bulk reorder for partner</button>
 <button class="small" id="add-dispatch">+ QC / dispatch task</button>
 <button class="small" id="add-partner-return">+ Return to weaver</button>
 <button class="small" id="add-notice">+ Announcement</button></div>
 ${announcementBoardHtml()}
 <h3>Low-stock auto-alert list</h3>
 ${table(['Picture','SKU','Piece','Stock','In weaving','Ready date','Partner','Suggested qty','Open reorder',''],
  low.map(p=>{const o=openReorderFor(p.id);return `<tr><td>${thumbHtml(p)}</td><td>${esc(p.sku)}</td>
   <td><b>${esc(p.name)}</b></td><td><span class="tag bad">${num(p.stock)} left</span></td>
   <td>${num(p.in_weaving_qty)}</td><td>${esc(p.ready_on||'—')}</td>
   <td>${esc(partnerById(partnerIdForProduct(p))?.name||p.weaver||'Not linked')}</td>
   <td>${suggestedReorderQty(p)}</td><td>${o?esc(o.code)+' · '+esc(o.status):'—'}</td>
   <td><button class="small" data-reorder="${esc(p.id)}">Place reorder</button></td></tr>`}),
  'No low-stock pieces — all above threshold '+DB.settings.low_stock+'.')}
 <h3>Reorder requests</h3>
 ${table(['Code','Partner','Piece','Qty','Needed by','Priority','Status / progress','Expected ready','Expected dispatch','QC photo','Weaver note',''],
  reqs.map(r=>`<tr><td><b>${esc(r.code)}</b><br><small>${esc(r.requested_on||'')}</small></td>
   <td>${esc(partnerById(r.partner_id)?.name||'')}</td><td>${esc(r.piece_name||'')}<br><small>${esc(r.sku||'')}</small></td>
   <td>${r.qty}</td><td>${esc(r.needed_by||'—')}${REORDER_OPEN.includes(r.status)&&r.needed_by&&r.needed_by<today()?' <span class="tag bad">Overdue</span>':''}</td>
   <td>${esc(r.priority||'Normal')}</td><td>${reorderTag(r.status)}${reorderProgress(r)}</td>
   <td>${esc(r.expected_ready_on||'—')}</td><td>${esc(r.expected_dispatch_on||'—')}</td>
   <td>${qcPhotoHtml(r.qc_photo_url)}</td><td>${esc(r.response_note||r.note||'')}</td>
   <td>${REORDER_OPEN.includes(r.status)?`<button class="small" data-receive-reorder="${esc(r.id)}">Mark received (+stock)</button>
   <button class="small" data-cancel-reorder="${esc(r.id)}">Cancel</button>`:r.status==='Received'?'<span class="tag ok">Stock added</span>':''}</td></tr>`),
  'No reorder requests yet — place one from the low-stock list.')}
 <h3>Dispatch / QC tasks</h3>
 ${table(['Code','Partner','Order','Piece','Qty','Expected dispatch','Status','QC photo','Note'],
  (DB.dispatch_tasks||[]).map(x=>`<tr><td>${esc(x.code)}</td><td>${esc(partnerById(x.partner_id)?.name||'')}</td>
   <td>${esc(x.order_no||'—')}</td><td>${esc(x.piece_name)}<br><small>${esc(x.sku||'')}</small></td><td>${x.qty}</td>
   <td>${esc(x.expected_dispatch_on||'—')}</td><td>${esc(x.status)}</td><td>${qcPhotoHtml(x.qc_photo_url)}</td><td>${esc(x.note||'')}</td></tr>`),
  'No dispatch / QC tasks yet.')}
 <h3>Returns to weaver</h3>
 ${table(['Code','Partner','Piece','Qty','Reason','Tracking','Sent','Status','Received / QC note'],
  (DB.partner_returns||[]).map(x=>`<tr><td>${esc(x.code)}</td><td>${esc(partnerById(x.partner_id)?.name||'')}</td>
   <td>${esc(x.piece_name)}<br><small>${esc(x.sku||'')}</small></td><td>${x.qty}</td><td>${esc(x.reason)}</td>
   <td>${esc(x.tracking_ref||'—')}</td><td>${esc(x.sent_on||'')}</td><td>${esc(x.status)}</td>
   <td>${esc(x.received_on||'')}${x.qc_note?' · '+esc(x.qc_note):''}</td></tr>`),
  'No returns to weaver tracked yet.')}
 <h3>Payout due calendar</h3>
 ${table(['Due date','Total due','Statements'],
  payoutDueCalendar().map(g=>`<tr><td><b>${esc(g.due_on)}</b></td><td><b>${INR(g.total)}</b></td>
   <td>${g.rows.map(({x,b})=>esc(partnerById(x.partner_id)?.name||'')+' '+esc(x.statement_no||'')+' '+INR(b.balance)).join('<br>')}</td></tr>`),
  'No payout balances due.')}
 <h3>Ops audit trail</h3>
 ${table(['When','Actor','Action'],opsAuditRows().map(a=>`<tr><td>${esc(new Date(a.at).toLocaleString('en-IN'))}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td></tr>`),
  'No ops audit entries yet.')}`;}
/* ---------- weaver: reorder requests + dispatch/QC + returns ---------- */
function viewMyReorders(){
 const reqs=myReorders(), tasks=myDispatchTasks(), rets=myPartnerReturns();
 const open=reqs.filter(r=>REORDER_OPEN.includes(r.status));
 return `<h2>Reorder Requests</h2>${previewBanner()}
 <div class="cards">
  <div class="card">New requests<b>${reqs.filter(r=>r.status==='Requested').length}</b>waiting for your response</div>
  <div class="card">Open requests<b>${open.length}</b></div>
  <div class="card">Dispatch / QC tasks<b>${tasks.filter(x=>!['Dispatched','Cancelled'].includes(x.status)).length}</b>open</div>
  <div class="card">Returns coming to you<b>${rets.filter(x=>!['Closed','Cancelled'].includes(x.status)).length}</b></div>
 </div>
 ${announcementBoardHtml()}
 <h3>My reorder requests</h3>
 ${reqs.length?`<div class="grid2">${reqs.map(r=>`<div class="card">
   <b style="font-size:1.05rem">${esc(r.code)} · ${esc(r.piece_name||r.sku||'')}</b>
   <p>${r.qty} pieces · Needed by <b>${esc(r.needed_by||'—')}</b> · Priority ${esc(r.priority||'Normal')} ${reorderTag(r.status)}</p>
   ${r.note?`<p class="small">Note: ${esc(r.note)}</p>`:''}
   ${reorderProgress(r)}
   <div class="qc-box">${qcPhotoHtml(r.qc_photo_url)}</div>
   ${REORDER_OPEN.includes(r.status)?`<form class="reorder-update" data-reorder-form="${esc(r.id)}">
    <label>Status<select name="status">${REORDER_STATUSES.filter(st=>st!=='Received').map(st=>`<option ${r.status===st?'selected':''}>${st}</option>`).join('')}</select></label>
    <label>Expected ready date<input name="expected_ready_on" type="date" value="${esc(r.expected_ready_on||'')}"></label>
    <label>Expected dispatch date<input name="expected_dispatch_on" type="date" value="${esc(r.expected_dispatch_on||'')}"></label>
    <label>QC / dispatch photo<input type="file" accept="image/*" data-qc-file="${esc(r.id)}">
    <small class="hint">Photo is compressed automatically. Upload before dispatch.</small></label>
    <label>Your note<input name="response_note" value="${esc(r.response_note||'')}" placeholder="e.g. On loom, ready Friday"></label>
    <div class="toolbar">
     ${r.status==='Requested'?`<button type="button" class="small" data-accept-reorder="${esc(r.id)}">Accept</button>
     <button type="button" class="small" data-decline-reorder="${esc(r.id)}">Decline</button>`:''}
     <button class="small">Update status</button>
    </div></form>`:`<p class="small muted">${r.status==='Received'?'Received by Kamakshi Handlooms'+(r.received_on?' on '+esc(r.received_on):'')+'. Thank you.':'This request is closed.'}</p>`}
  </div>`).join('')}</div>`:'<p class="muted">No reorder requests yet — new requests will appear here with a badge.</p>'}
 <h3>Dispatch / QC tasks</h3>
 ${tasks.length?`<div class="grid2">${tasks.map(x=>`<div class="card">
   <b style="font-size:1.05rem">${esc(x.code)} · ${esc(x.piece_name)}</b>
   <p>${x.qty} pieces${x.order_no?' · Order '+esc(x.order_no):''} · Expected dispatch <b>${esc(x.expected_dispatch_on||'—')}</b></p>
   ${x.note?`<p class="small">${esc(x.note)}</p>`:''}<div class="qc-box">${qcPhotoHtml(x.qc_photo_url)}</div>
   ${!['Dispatched','Cancelled'].includes(x.status)?`<form data-dispatch-form="${esc(x.id)}">
    <label>Status<select name="status">${DISPATCH_STATUSES.map(st=>`<option ${x.status===st?'selected':''}>${st}</option>`).join('')}</select></label>
    <label>Expected dispatch date<input name="expected_dispatch_on" type="date" value="${esc(x.expected_dispatch_on||'')}"></label>
    <label>QC photo<input type="file" accept="image/*" data-qc-file="dsp-${esc(x.id)}"></label>
    <button class="small">Update dispatch task</button></form>`:`<p class="small muted">Status: ${esc(x.status)}</p>`}
  </div>`).join('')}</div>`:'<p class="muted">No dispatch / QC tasks yet.</p>'}
 <h3>Returns coming back to you</h3>
 ${table(['Code','Piece','Qty','Reason','Tracking','Sent','Status','Your update'],
  rets.map(x=>`<tr><td>${esc(x.code)}</td><td>${esc(x.piece_name)}<br><small>${esc(x.sku||'')}</small></td><td>${x.qty}</td>
   <td>${esc(x.reason)}</td><td>${esc(x.tracking_ref||'—')}</td><td>${esc(x.sent_on||'')}</td><td>${esc(x.status)}</td>
   <td>${!['Closed','Cancelled'].includes(x.status)?`<form data-return-form="${esc(x.id)}">
    <select name="status">${PARTNER_RETURN_STATUSES.map(st=>`<option ${x.status===st?'selected':''}>${st}</option>`).join('')}</select>
    <input name="qc_note" placeholder="QC note" value="${esc(x.qc_note||'')}">
    <button class="small">Update</button></form>`:esc(x.qc_note||'')}</td></tr>`),
  'No returns tracked yet.')}`;}


const VIEWS={'Dashboard':viewDashboard,'Products':viewProducts,'Inventory':viewInventory,'Order Pipeline':viewPipeline,'Orders':viewOrders,'Sales Ledger':viewLedger,'Sales Report':viewReport,'Collections':viewCollections,'Accounting':viewAccounting,'Invoices':viewInvoices,'Reconcile':viewReconcile,'Partners':viewPartners,'Reorders':viewReorders,'Weaver Ledger':viewWeaver,'My Pieces':viewMyPieces,'Reorder Requests':viewMyReorders,'My Payments':viewMyPayments,'My Profile':viewMyProfile,'GST & Returns':viewGstReturns,'Audit Log':viewAudit,'Security':viewSecurity};
function previewAsPartner(partnerId){
 const w=partnerById(partnerId);if(!w)return;
 previewingPartner=true;role='weaver';currentPartnerId=w.id;currentPartner=w;tab='My Pieces';
 $('#who').textContent=(demo?'Demo · ':'')+'Previewing as '+w.name;render();}
function exitPreview(){
 previewingPartner=false;role='admin';currentPartnerId=null;currentPartner=null;tab='Partners';
 $('#who').textContent=demo?'Demo mode (empty)':(user?.email||'');render();}
function render(){
 renderTabs();$('#main').innerHTML=VIEWS[tab]();saveDB();
 const exitBtn=$('#exit-preview');if(exitBtn)exitBtn.onclick=exitPreview;
 if(tab==='My Pieces')$$('#main [data-my-edit]').forEach(b=>b.onclick=()=>myPieceForm(myProducts().find(x=>String(x.id)===b.dataset.myEdit)));
 if(tab==='My Profile'){$('#profile-form').onsubmit=async e=>{e.preventDefault();
   const name=new FormData(e.target).get('display_name');
   const login=(DB.partner_users||[]).find(x=>String(x.partner_id)===String(currentPartnerId));
   if(login)login.display_name=name;saveDB();audit('Updated display name');
   if(!demo&&!previewingPartner){try{await dataFetch('/rpc/partner_update_profile',{method:'POST',body:JSON.stringify({p_display_name:name})})}catch(err){console.warn(err)}}
   render();};}
 if(tab==='Reorders'){
  $('#place-reorder').onclick=()=>reorderForm();
  $('#bulk-reorder').onclick=()=>bulkReorderForm();
  $('#add-dispatch').onclick=()=>dispatchTaskForm();
  $('#add-partner-return').onclick=partnerReturnForm;
  $('#add-notice').onclick=announcementForm;
  $$('#main [data-reorder]').forEach(b=>b.onclick=()=>reorderForm(DB.products.find(x=>String(x.id)===b.dataset.reorder)));
  $$('#main [data-receive-reorder]').forEach(b=>b.onclick=()=>{
   const r=(DB.reorder_requests||[]).find(x=>String(x.id)===b.dataset.receiveReorder);
   if(r&&confirm('Mark '+r.code+' received? '+r.qty+' pieces will be added to stock.')){markReorderReceived(r);render();}});
  $$('#main [data-cancel-reorder]').forEach(b=>b.onclick=()=>{
   const r=(DB.reorder_requests||[]).find(x=>String(x.id)===b.dataset.cancelReorder);
   if(r&&confirm('Cancel reorder '+r.code+'?')){updateReorderStatus(r,'Cancelled');render();}});
  $$('#main [data-deactivate-notice]').forEach(b=>b.onclick=()=>{
   const a=(DB.partner_announcements||[]).find(x=>String(x.id)===b.dataset.deactivateNotice);
   if(a){a.active=false;audit('Announcement '+a.code+' deactivated');saveDB();pushOpsRow('partner_announcements',a);render();}});}
 if(tab==='Reorder Requests'||tab==='My Pieces'){
  $$('#main [data-qc-file]').forEach(inp=>inp.onchange=async()=>{
   const file=inp.files&&inp.files[0];if(!file)return;
   try{qcPhotoDraft[inp.dataset.qcFile]=await compressImageFile(file);
    alert('QC photo attached — press Update to save it.');}
   catch(err){alert(err.message||'Photo could not be read.');}});
  $$('#main [data-reorder-form]').forEach(f=>f.onsubmit=e=>{e.preventDefault();
   const r=myReorders().find(x=>String(x.id)===f.dataset.reorderForm);if(!r)return;
   const d=Object.fromEntries(new FormData(f));
   updateReorderStatus(r,d.status,d.expected_ready_on,d.response_note,
    {expected_dispatch_on:d.expected_dispatch_on,qc_photo_url:qcPhotoDraft[r.id]||''});
   delete qcPhotoDraft[r.id];render();});
  $$('#main [data-accept-reorder]').forEach(b=>b.onclick=()=>{
   const r=myReorders().find(x=>String(x.id)===b.dataset.acceptReorder);if(!r)return;
   const f=b.closest('form'),d=f?Object.fromEntries(new FormData(f)):{};
   updateReorderStatus(r,'Accepted',d.expected_ready_on,d.response_note,
    {expected_dispatch_on:d.expected_dispatch_on,qc_photo_url:qcPhotoDraft[r.id]||''});
   delete qcPhotoDraft[r.id];render();});
  $$('#main [data-decline-reorder]').forEach(b=>b.onclick=()=>{
   const r=myReorders().find(x=>String(x.id)===b.dataset.declineReorder);if(!r)return;
   const f=b.closest('form'),d=f?Object.fromEntries(new FormData(f)):{};
   if(confirm('Decline reorder '+r.code+'?')){updateReorderStatus(r,'Cancelled',null,d.response_note||'Declined by weaver');render();}});
  $$('#main [data-dispatch-form]').forEach(f=>f.onsubmit=e=>{e.preventDefault();
   const x=myDispatchTasks().find(y=>String(y.id)===f.dataset.dispatchForm);if(!x)return;
   const d=Object.fromEntries(new FormData(f));
   x.status=qcPhotoDraft['dsp-'+x.id]&&d.status==='QC pending'?'QC photo uploaded':d.status;
   x.expected_dispatch_on=d.expected_dispatch_on||x.expected_dispatch_on;
   if(qcPhotoDraft['dsp-'+x.id])x.qc_photo_url=qcPhotoDraft['dsp-'+x.id];
   delete qcPhotoDraft['dsp-'+x.id];
   audit('Dispatch/QC '+x.code+' -> '+x.status);saveDB();pushOpsRow('dispatch_tasks',x);render();});
  $$('#main [data-return-form]').forEach(f=>f.onsubmit=e=>{e.preventDefault();
   const x=myPartnerReturns().find(y=>String(y.id)===f.dataset.returnForm);if(!x)return;
   const d=Object.fromEntries(new FormData(f));
   x.status=d.status;x.qc_note=d.qc_note||'';
   if(d.status==='Received by weaver'&&!x.received_on)x.received_on=today();
   audit('Return to weaver '+x.code+' -> '+x.status);saveDB();pushOpsRow('partner_returns',x);render();});}
 if(tab==='Partners'){
  $('#add-partner').onclick=partnerForm;
  $('#invite-partner').onclick=()=>inviteForm();
  $('#add-payout').onclick=payoutForm;
  $('#gen-payouts').onclick=generatePayouts;
  $$('#main [data-invite]').forEach(b=>b.onclick=()=>inviteForm(b.dataset.invite));
  $$('#main [data-preview]').forEach(b=>b.onclick=()=>previewAsPartner(b.dataset.preview));
  $$('#main [data-bulk-reorder]').forEach(b=>b.onclick=()=>bulkReorderForm(b.dataset.bulkReorder));
  $$('#main [data-copy-invite]').forEach(b=>b.onclick=()=>{const w=partnerById(b.dataset.copyInvite);
   const text=inviteText(w,partnerLoginFor(w.id));
   if(navigator.clipboard)navigator.clipboard.writeText(text);alert('Invite copied — send it to the weaver.');});
  $$('#main [data-toggle-login]').forEach(b=>b.onclick=()=>{const login=partnerLoginFor(b.dataset.toggleLogin);
   if(!login)return;login.status=login.status==='disabled'?'invited':'disabled';
   audit('Weaver login '+login.status+': '+login.email);saveDB();pushPartnerUser(login);render();});
  $$('#main [data-edit-payout]').forEach(b=>b.onclick=()=>payoutForm((DB.partner_payouts||[]).find(x=>String(x.id)===b.dataset.editPayout)));
  $$('#main [data-record-payment]').forEach(b=>b.onclick=()=>recordPaymentForm((DB.partner_payouts||[]).find(x=>String(x.id)===b.dataset.recordPayment)));}
 if(tab==='Products'){productRows();$('#q').oninput=productRows;$('#f-status').onchange=productRows;
  $('#add-product').onclick=()=>productForm();$('#exp-products').onclick=()=>exportCSV('kamakshi-products.csv',productExportRows());
  $('#imp-products').onchange=async e=>{const rows=parseCSV(await e.target.files[0].text());rows.forEach(r=>{if(!r.sku||skuTaken(r.sku))r.sku=nextSku(r.weave||WEAVES[0]);bumpCounter(r.sku);
 r.slug=slugify(r.slug||r.name||r.sku);if(slugTaken(r.slug))r.slug=r.slug+'-'+slugify(r.sku);
 r.gallery_urls=galleryOf(r);r.design=r.design||'';r.video_url=r.video_url||'';
 DB.products.unshift({id:'p'+Date.now()+Math.random(),reserved:0,sold:0,status:'draft',...r,price:Number(r.price||0),compare_price:Number(r.compare_price||0)||'',stock:Number(r.stock||0)})});audit('Imported '+rows.length+' products CSV');saveDB();render()};}
 if(tab==='Inventory'){
  $('#inv-add-product').onclick=()=>productForm();
  $('#inv-adjust').onclick=()=>stockAdjustmentForm();
  $('#exp-inventory').onclick=()=>exportCSV('kamakshi-inventory.csv',inventoryRows());
  $('#imp-inventory').onchange=async e=>{const file=e.target.files&&e.target.files[0];if(!file)return;
   const rows=parseCSV(await file.text());let updated=0,added=0;
   rows.forEach(r=>{const sku=String(r.sku||'').trim();if(!sku)return;
    const stock=Math.max(0,Math.trunc(Number(r.stock)||0));
    const existing=DB.products.find(x=>String(x.sku).toLowerCase()===sku.toLowerCase());
    if(existing){const delta=stock-num(existing.stock);existing.stock=stock;
     if(delta)recordStockAdjustment(existing,delta,'Inventory CSV import',existing.weaver);updated++;}
    else{DB.products.unshift({id:'p'+Date.now()+Math.random(),sku:sku.toUpperCase(),name:r.piece||r.name||sku,
     price:Number(r.price||0),compare_price:Number(r.compare_price||0),colour:r.colour||'',border:r.border||'',
     fabric:r.fabric||'Cotton',weaver:r.held_by||r.weaver||'',origin:r.origin||'',stock,reserved:0,sold:0,
     court:COURTS.includes(r.court)?r.court:COURTS[5],weave:WEAVES.includes(r.weave)?r.weave:WEAVES[0],
     zari:'Tested zari',status:'draft',gi:'Pending verification',handloom_mark:'Pending',photo_url:/^https?:\/\//i.test(r.photo_url||'')?r.photo_url:''});added++;}});
   audit(`Imported inventory CSV: ${updated} updated, ${added} added`);saveDB();render();};
  $$('#main [data-reorder]').forEach(b=>b.onclick=()=>reorderForm(DB.products.find(x=>String(x.id)===b.dataset.reorder)));
  $$('#main [data-adj]').forEach(b=>b.onclick=()=>{const[id,d]=b.dataset.adj.split(':');
   const p=DB.products.find(x=>x.id===id);if(!p)return;
   const applied=Math.max(Number(d),-num(p.stock));if(!applied)return;
   p.stock=num(p.stock)+applied;recordStockAdjustment(p,applied,'Quick adjustment',p.weaver);
   saveDB();pushProduct(p);render()});}
 if(tab==='Order Pipeline'||tab==='Orders')$$('#main [data-order]').forEach(b=>b.onclick=()=>orderModal(DB.orders.find(o=>o.id===b.dataset.order)));
 if(tab==='Orders')$$('#main [data-dispatch-order]').forEach(b=>b.onclick=()=>dispatchTaskForm(DB.orders.find(o=>String(o.id)===b.dataset.dispatchOrder)));
 if(tab==='Orders'){$('#exp-orders').onclick=()=>exportCSV('kamakshi-orders.csv',DB.orders);
  $('#add-order').onclick=()=>{if(!DB.products.length){alert('Add your first piece in Products before creating an order.');return}
   simpleForm('Add order',codeField('Order number','order')+
   `<label>Customer<input name="customer" required></label>
    <label>Piece<select name="product">${DB.products.map(p=>`<option value="${esc(p.name)}" data-price="${p.price}">${esc(p.name)} (${esc(p.sku)})</option>`).join('')}</select></label>
    <label>Qty<input name="qty" type="number" value="1" min="1" required></label>
    <label>Channel<select name="channel"><option>Website</option><option>WhatsApp</option><option>Offline</option></select></label>
    <label>Payment<select name="payment"><option>UPI</option><option>COD</option><option>Card</option><option>Bank transfer</option></select></label>
    <label>Customer state<input name="state" value="Kerala" required></label>`,d=>{
    const code=wire.value(); if(!wire.check()){$('#f-code').focus();return}
    const prod=DB.products.find(p=>p.name===d.product),price=prod?.price||0,qty=Math.max(1,Number(d.qty)||1);
    bumpCounter(code);
    DB.orders.unshift({id:'o'+Date.now(),no:code,date:today(),customer:d.customer,channel:d.channel,product:d.product,qty,gross:price*qty,discount:0,shipping:0,gst_rate:5,weaver_cost:Math.round(price*qty*0.7),fees:0,payment:d.payment,payment_status:'Pending',stage:'New',awb:'',courier:'',state:d.state});
    audit('Added order '+code);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('order');};}
 if(tab==='Sales Ledger')$('#exp-ledger').onclick=()=>exportCSV('kamakshi-sales-ledger.csv',DB.orders.map(o=>({order:o.no,date:o.date,channel:o.channel,...orderMath(o),weaver_cost:o.weaver_cost,fees:o.fees})));
 if(tab==='Accounting'){$('#exp-acc').onclick=()=>exportCSV('kamakshi-ledger.csv',DB.orders);
  $('#add-expense').onclick=()=>{simpleForm('Add expense',codeField('Voucher number','expense')+
   `<label>Expense head<input name="head" required></label><label>Amount ₹<input name="amount" type="number" min="1" required></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.expenses.unshift({id:'e'+Date.now(),no:code,date:today(),head:d.head,amount:Number(d.amount)});
   audit('Expense '+code+' '+d.head+' '+INR(d.amount));saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('expense');};}
 if(tab==='Invoices'){$('#gen-inv').onclick=generateInvoice;
  let invTouched=false;const invNo=$('#inv-no');
  invNo.addEventListener('input',()=>{invTouched=true;$('#inv-no-error').hidden=true});
  $('#inv-type').onchange=e=>{if(!invTouched)invNo.value=nextCode(DOC_KIND[e.target.value]||'invoice')};}
 if(tab==='Reconcile'){$('#exp-settle').onclick=()=>exportCSV('kamakshi-settlements.csv',DB.settlements);
  $('#add-settle').onclick=()=>{simpleForm('Add settlement',codeField('Settlement reference','settlement')+
   `<label>Order no.<input name="order" required></label><label>Net credited ₹<input name="net" type="number" required></label>
    <label>Bank UTR (from bank statement)<input name="utr"></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);const net=Number(d.net);
   DB.settlements.unshift({id:'s'+Date.now(),ref:code,date:today(),source:'Manual',order:d.order,gross:net,fees:0,gst_on_fees:0,tcs:0,net,status:DB.orders.some(o=>o.no===d.order)?'Matched':'Unmatched',utr:d.utr||''});
   audit('Settlement '+code+' added '+d.order);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('settlement');};
  $('#imp-settle').onchange=async e=>{const rows=parseCSV(await e.target.files[0].text());rows.forEach(r=>{if(!r.ref||codeTaken('settlement',r.ref))r.ref=nextCode('settlement');bumpCounter(r.ref);DB.settlements.unshift({id:'s'+Date.now()+Math.random(),status:'Unmatched',...r})});audit('Imported '+rows.length+' settlements CSV');saveDB();render()};}
 if(tab==='Collections'){$('#add-payment').onclick=()=>{simpleForm('Record payment',codeField('Receipt number','receipt')+
   `<label>Order no.<input name="order" required></label><label>Amount ₹<input name="amount" type="number" min="1" required></label>
    <label>Method<select name="method"><option>UPI</option><option>COD</option><option>Card</option><option>Bank transfer</option></select></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.payments.unshift({id:'pay'+Date.now(),ref:code,order:d.order,amount:Number(d.amount),method:d.method,date:today(),status:'Received'});
   audit('Payment '+code+' '+INR(d.amount)+' for '+d.order);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('receipt');};}
 if(tab==='Weaver Ledger'){
  $('#add-weaver').onclick=partnerForm;
  $('#add-po').onclick=()=>{simpleForm('Add purchase order',codeField('PO number','po')+
   `<label>Supplier<input name="supplier" required></label><label>Item<input name="item" required></label>
    <label>Amount ₹<input name="amount" type="number" min="0" required></label>
    <label>Status<select name="status"><option>Open</option><option>Partially received</option><option>Received</option><option>Closed</option></select></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.purchase_orders.unshift({id:'po'+Date.now(),no:code,supplier:d.supplier,item:d.item,amount:Number(d.amount),status:d.status});
   audit('Added '+code);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('po');};
  $('#add-grn').onclick=()=>{simpleForm('Add GRN — goods received',codeField('GRN number','grn')+
   `<label>Against PO no.<input name="po"></label><label>Supplier<input name="supplier" required></label>
    <label>Item<input name="item" required></label><label>Qty received<input name="qty" type="number" min="1" required></label>
    <label>QC<select name="qc"><option>Passed</option><option>Passed with notes</option><option>Rejected</option></select></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.grns=DB.grns||[];DB.grns.unshift({id:'g'+Date.now(),no:code,date:today(),po:d.po,supplier:d.supplier,item:d.item,qty:Number(d.qty),qc:d.qc});
   audit('Added '+code);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('grn');};}
 if(tab==='GST & Returns'){
  $('#add-return').onclick=()=>{simpleForm('Add return / RTO',codeField('Return reference','return')+
   `<label>Type<select name="rtype" id="f-rtype"><option value="return">Customer return (RET)</option><option value="rto">RTO — undelivered (RTO)</option></select></label>
    <label>Order no.<input name="order" required></label><label>Reason<input name="reason" required></label>
    <label>QC grade<select name="qc_grade"><option>A — resellable</option><option>B — seconds</option><option>C — damaged</option></select></label>
    <label>Status<select name="status"><option>Received</option><option>QC pending</option><option>Refunded</option><option>Restocked</option></select></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.returns.unshift({id:'r'+Date.now(),ref:code,order:d.order,reason:d.reason,qc_grade:d.qc_grade,status:d.status});
   audit('Added return '+code);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('return');
   $('#f-rtype').onchange=e=>wire.refresh(e.target.value);};
  $('#add-batch').onclick=()=>{simpleForm('Add batch / lot',codeField('Batch code','batch')+
   `<label>SKU<input name="sku" required></label><label>Supplier / society<input name="supplier" required></label>
    <label>Qty<input name="qty" type="number" min="1" required></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.batches=DB.batches||[];DB.batches.unshift({id:'b'+Date.now(),code,date:today(),sku:d.sku,supplier:d.supplier,qty:Number(d.qty)});
   audit('Added batch '+code);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('batch');};}
}


/* ---------- Neon Data API sync (live mode only; RLS decides visibility) ---------- */
const AUTH_URL=(cfg.NEON_AUTH_URL||'').replace(/\/$/,''), DATA_URL=(cfg.NEON_DATA_API_URL||'').replace(/\/$/,'');
async function authFetch(path,opts={}){
 const headers={'Content-Type':'application/json',...(opts.headers||{})};
 if(sessionToken)headers.Authorization='Bearer '+sessionToken;
 const r=await fetch(AUTH_URL+path,{credentials:'include',...opts,headers});
 const hdrJwt=r.headers&&r.headers.get?r.headers.get('set-auth-jwt'):null;
 if(hdrJwt)cacheJwt(hdrJwt);
 const data=await r.json().catch(()=>null);
 if(!r.ok)throw new Error(data?.message||data?.error||('Auth error '+r.status));
 return data;
}
let jwtRefreshTimer=null;
function cacheJwt(token){
 let exp=Date.now()+10*60000; // Neon JWTs live ~15 min; fallback if unparsable
 try{const p=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  if(p.exp)exp=p.exp*1000-30000;}catch(e){}
 jwtCache={token,exp};
 // Refresh in the background ~1 min before expiry while signed in, so a
 // long-lived tab never hits an expired JWT mid-action.
 clearTimeout(jwtRefreshTimer);
 if(user&&!demo)jwtRefreshTimer=setTimeout(()=>{jwtCache={token:'',exp:0};getJwt().catch(()=>{});},
  Math.max(5000,exp-Date.now()-60000));
 return token;
}
async function getJwt(){
 if(jwtCache.token&&Date.now()<jwtCache.exp)return jwtCache.token;
 const d=await authFetch('/token',{method:'GET'});
 if(!d?.token)throw new Error('No JWT issued by Neon Auth');
 return cacheJwt(d.token);
}
async function dataFetch(path,opts={}){
 const jwt=await getJwt();
 const r=await fetch(DATA_URL+path,{...opts,headers:{'Content-Type':'application/json',Authorization:'Bearer '+jwt,Prefer:'return=minimal',...(opts.headers||{})}});
 if(!r.ok){const t=await r.text().catch(()=>'');throw new Error('Data API '+r.status+' '+t.slice(0,160))}
 return r.status===204?null:r.json().catch(()=>null);
}
async function syncFromNeon(){
 if(demo)return;
 const grab=async path=>{try{return await dataFetch(path)}catch(e){console.warn('sync',path,e);return null}};
 try{
  if(role==='weaver'){
   // RLS returns only this partner's rows. Orders/customers/margins are
   // never fetched in the weaver view.
   const [prods,payouts,logins,partners,adjustments,settles,reorders,notices,dispatches,partnerReturns]=await Promise.all([
    grab('/products?select=*&order=sort_order.asc'),
    grab('/partner_payouts?select=*&order=due_on.asc'),
    grab('/partner_users?select=*'),
    grab('/weavers?select=*'),
    grab('/stock_adjustments?select=*&order=created_at.desc&limit=50'),
    grab('/settlements?select=id,partner_id,order_no,settled_on,status'),
    grab('/reorder_requests?select=*&order=created_at.desc'),
    grab('/partner_announcements?select=*&order=created_at.desc'),
    grab('/dispatch_tasks?select=*&order=created_at.desc'),
    grab('/partner_returns?select=*&order=created_at.desc')]);
   if(prods)DB.products=prods.filter(x=>!x.illustrative).map(x=>({...x,gi:x.gi_status}));
   if(payouts)DB.partner_payouts=payouts;
   if(logins)DB.partner_users=logins;
   if(partners&&partners.length){DB.weavers=partners;
    currentPartner=partnerById(currentPartnerId)||currentPartner;}
   if(adjustments)DB.stock_adjustments=adjustments.map(a=>({date:(a.created_at||'').slice(0,10),
    sku:(a.reason||'').split(' · ')[0],product:'',delta:a.delta,reason:a.reason,
    location:'',stock_after:'',actor:a.actor_email,partner_id:a.partner_id}));
   if(settles)DB.settlements=settles.map(x=>({order:x.order_no,date:x.settled_on,...x}));
   if(reorders)DB.reorder_requests=reorders;
   if(notices)DB.partner_announcements=notices;
   if(dispatches)DB.dispatch_tasks=dispatches;
   if(partnerReturns)DB.partner_returns=partnerReturns;
   DB.orders=[]; // never in weaver memory
  }else{
   const [prods,ords,partners,logins,payouts,adjustments,reorders,notices,dispatches,partnerReturns]=await Promise.all([
    grab('/products?select=*&order=sort_order.asc'),
    grab('/orders?select=*&order=order_date.desc'),
    grab('/weavers?select=*'),
    grab('/partner_users?select=*'),
    grab('/partner_payouts?select=*&order=due_on.asc'),
    grab('/stock_adjustments?select=*&order=created_at.desc&limit=100'),
    grab('/reorder_requests?select=*&order=created_at.desc'),
    grab('/partner_announcements?select=*&order=created_at.desc'),
    grab('/dispatch_tasks?select=*&order=created_at.desc'),
    grab('/partner_returns?select=*&order=created_at.desc')]);
   if(prods)DB.products=prods.filter(x=>!x.illustrative).map(x=>({...x,gi:x.gi_status}));
   if(ords)DB.orders=ords.filter(o=>!o.illustrative).map(o=>({...o,no:o.order_no,date:o.order_date,product:o.order_no,qty:1,payment:o.payment_method}));
   if(partners)DB.weavers=partners;
   if(logins)DB.partner_users=logins;
   if(payouts)DB.partner_payouts=payouts;
   if(reorders)DB.reorder_requests=reorders;
   if(notices)DB.partner_announcements=notices;
   if(dispatches)DB.dispatch_tasks=dispatches;
   if(partnerReturns)DB.partner_returns=partnerReturns;
   if(!reorders)$('#sync-state').textContent='Reorder/ops tables not found — re-run neon/weaver-login.sql, then refresh schema cache.';
   if(adjustments&&adjustments.length)DB.stock_adjustments=adjustments.map(a=>({date:(a.created_at||'').slice(0,10),
    sku:(a.reason||'').split(' · ')[0],product:'',delta:a.delta,reason:a.reason,
    location:'',stock_after:'',actor:a.actor_email,partner_id:a.partner_id}));
   if(!logins)$('#sync-state').textContent='Weaver login tables not found — run neon/weaver-login.sql in Neon, then refresh schema cache.';
   await dataFetch('/audit_log',{method:'POST',body:JSON.stringify({actor:user?.email,action:'Portal data sync'})}).catch(()=>{});
  }
  if(role==='weaver'||DB.partner_users)$('#sync-state').textContent=$('#sync-state').textContent||'';
  render();
 }catch(err){$('#sync-state').textContent='Sync issue — tell Flint: '+(err.message||err);}
}
async function pushWeaver(w){
 if(demo||role!=='admin')return;
 const row={code:w.code||null,name:w.name,type:w.type,place:w.place,phone:w.phone||null,
  email:w.email||null,terms:w.terms,balance_due:num(w.balance_due)};
 try{const out=await dataFetch('/weavers?on_conflict=code',{method:'POST',
   headers:{Prefer:'resolution=merge-duplicates,return=representation'},body:JSON.stringify(row)});
  if(out&&out[0])w.id=out[0].id;}
 catch(err){console.warn('Neon partner sync failed (run weaver-login.sql?)',err);
  $('#sync-state').textContent='Partner saved locally — Neon sync needs neon/weaver-login.sql run first.';}
}
async function pushPartnerUser(login){
 if(demo||role!=='admin')return;
 if(!isUuid(login.partner_id)){alert('Invite saved locally. This partner is not in Neon yet — add/sync the partner first, then invite again.');return}
 try{await dataFetch('/partner_users?on_conflict=email',{method:'POST',
  headers:{Prefer:'resolution=merge-duplicates,return=minimal'},
  body:JSON.stringify({email:login.email,partner_id:login.partner_id,
   display_name:login.display_name||null,status:login.status||'invited'})});}
 catch(err){alert('Invite saved locally, Neon sync failed: '+err.message+' — run neon/weaver-login.sql first.');}
}
async function pushPayout(row){
 if(demo||role!=='admin'||!isUuid(row.partner_id))return;
 applyBreakup(row);
 const body={partner_id:row.partner_id,statement_no:row.statement_no||null,order_no:row.order_no||null,
  sku:row.sku||null,piece_name:row.piece_name||null,qty:row.qty||1,amount:num(row.amount),
  gross_amount:num(row.gross_amount),
  deduction_return_rto:num(row.deduction_return_rto),deduction_damage_qc:num(row.deduction_damage_qc),
  deduction_advance:num(row.deduction_advance),deduction_tds:num(row.deduction_tds),
  paid_amount:num(row.paid_amount),
  final_payment_amount:num(row.final_payment_amount)||null,final_payment_on:row.final_payment_on||null,
  final_payment_method:row.final_payment_method||null,final_payment_reference:row.final_payment_reference||null,
  last_payment_amount:num(row.last_payment_amount)||null,last_payment_on:row.last_payment_on||null,
  last_payment_method:row.last_payment_method||null,last_payment_reference:row.last_payment_reference||null,
  due_on:row.due_on||null,paid_on:row.paid_on||null,reference:row.reference||null,status:row.status||'Due'};
 try{
  if(isUuid(row.id))await dataFetch('/partner_payouts?id=eq.'+row.id,{method:'PATCH',body:JSON.stringify(body)});
  else{const out=await dataFetch('/partner_payouts',{method:'POST',
   headers:{Prefer:'return=representation'},body:JSON.stringify(body)});
   if(out&&out[0])row.id=out[0].id;}
 }catch(err){console.warn('Neon payout sync failed',err);}
}
const OPS_FIELDS={
 reorder_requests:['code','partner_id','product_id','sku','piece_name','qty','needed_by','priority','note','status','expected_ready_on','expected_dispatch_on','qc_photo_url','response_note','requested_by','requested_on','accepted_on','dispatched_on','received_on','cancelled_on'],
 partner_announcements:['code','partner_id','title','body','priority','expires_on','active','created_by'],
 dispatch_tasks:['code','partner_id','order_no','piece_name','sku','qty','expected_dispatch_on','note','status','qc_photo_url'],
 partner_returns:['code','partner_id','piece_name','sku','qty','reason','tracking_ref','sent_on','note','status','received_on','qc_note']};
async function pushReorder(row){
 if(demo||previewingPartner)return;
 if(role==='weaver'){
  if(!isUuid(row.id))return;
  try{await dataFetch('/rpc/partner_update_reorder',{method:'POST',body:JSON.stringify({
   p_id:row.id,p_status:row.status,p_expected_ready_on:row.expected_ready_on||null,
   p_expected_dispatch_on:row.expected_dispatch_on||null,
   p_qc_photo_url:row.qc_photo_url||null,p_response_note:row.response_note||null})});}
  catch(err){alert('Reorder update could not sync: '+err.message);}
  return;}
 if(row.status==='Received'&&isUuid(row.id)){
  try{await dataFetch('/rpc/admin_receive_reorder',{method:'POST',body:JSON.stringify({p_id:row.id})});return;}
  catch(err){console.warn('admin_receive_reorder failed, falling back to patch',err);}}
 pushOpsRow('reorder_requests',row);}
async function pushOpsRow(table,row){
 if(demo||previewingPartner)return;
 // Weaver writes go through checked RPCs (own rows, status fields only).
 if(role==='weaver'){
  if(!isUuid(row.id))return;
  try{
   if(table==='dispatch_tasks')await dataFetch('/rpc/partner_update_dispatch',{method:'POST',body:JSON.stringify({
    p_id:row.id,p_status:row.status,p_expected_dispatch_on:row.expected_dispatch_on||null,p_qc_photo_url:row.qc_photo_url||null})});
   else if(table==='partner_returns')await dataFetch('/rpc/partner_update_return',{method:'POST',body:JSON.stringify({
    p_id:row.id,p_status:row.status,p_qc_note:row.qc_note||null})});
  }catch(err){alert('Update could not sync: '+err.message);}
  return;}
 if(role!=='admin')return;
 const body={};
 (OPS_FIELDS[table]||[]).forEach(k=>{let v=row[k];
  if(['partner_id','product_id'].includes(k)&&!isUuid(v))v=null;
  if(v===''&&['needed_by','expected_ready_on','expected_dispatch_on','expires_on','requested_on','accepted_on','dispatched_on','received_on','cancelled_on','sent_on'].includes(k))v=null;
  body[k]=v===undefined?null:v;});
 if(table==='reorder_requests'&&!body.partner_id){console.warn('Reorder not synced: partner not in Neon yet');return}
 try{
  if(isUuid(row.id))await dataFetch('/'+table+'?id=eq.'+row.id,{method:'PATCH',body:JSON.stringify(body)});
  else{const out=await dataFetch('/'+table,{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(body)});
   if(out&&out[0])row.id=out[0].id;}
 }catch(err){console.warn('Neon '+table+' sync failed (re-run weaver-login.sql?)',err);
  $('#sync-state').textContent='Ops item saved locally — Neon sync needs neon/weaver-login.sql re-run.';}}
async function pushWeaverStock(p,photoUrl){
 if(demo||previewingPartner)return;
 if(!isUuid(p.id)){$('#sync-state').textContent='Stock saved locally — piece is not linked in Neon yet.';return}
 try{await dataFetch('/rpc/partner_update_stock',{method:'POST',body:JSON.stringify({
   p_product_id:p.id,p_stock:num(p.stock),p_available:p.weaver_available!==false,
   p_photo_url:photoUrl||null,p_reason:'Weaver stock update',
   p_in_weaving_qty:num(p.in_weaving_qty),p_ready_on:p.ready_on||null})});
  $('#sync-state').textContent='';}
 catch(err){alert('Stock update could not sync: '+err.message);}
}
async function pushProduct(p){
 if(demo)return;
 const row={sku:p.sku,name:p.name,price:p.price,compare_price:p.compare_price||null,court:p.court,weave:p.weave,
  fabric:p.fabric,zari:p.zari,border:p.border,colour:p.colour,stock:p.stock,reserved:p.reserved||0,sold:p.sold||0,
  weaver:p.weaver,partner_id:isUuid(p.partner_id)?p.partner_id:null,
  weaver_available:p.weaver_available!==false,in_weaving_qty:num(p.in_weaving_qty),ready_on:p.ready_on||null,
  origin:p.origin,gi_status:p.gi_status||p.gi||'Pending verification',handloom_mark:p.handloom_mark||'Pending',
  slug:p.slug||slugify(p.name||p.sku),gallery_urls:galleryOf(p),video_url:p.video_url||null,design:p.design||null,
  description:p.description||null,length_blouse:p.length_blouse||null,sort_order:num(p.sort_order),
  photo_url:productImage(p)||null,featured_finest:!!p.featured_finest,featured_rail:!!p.featured_rail,featured_court:!!p.featured_court,status:p.status};
 try{await dataFetch('/products?on_conflict=sku',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(row)});}
 catch(err){alert('Saved locally, Neon sync failed: '+err.message);}
}
async function pushOrderStage(o){
 if(demo)return;
 try{
  await dataFetch('/orders?order_no=eq.'+encodeURIComponent(o.no),{method:'PATCH',body:JSON.stringify({stage:o.stage,courier:o.courier,awb:o.awb,payment_status:o.payment_status})});
  await dataFetch('/order_events',{method:'POST',body:JSON.stringify({event:'Stage: '+o.stage,detail:o.no})});
  await dataFetch('/audit_log',{method:'POST',body:JSON.stringify({actor:user?.email,action:`Order ${o.no} -> ${o.stage}`})});
 }catch(err){console.warn('Neon order sync failed',err);}
}

/* ---------- auth: password + email-code step-up, allowlist, idle lock ----------
   HONEST LIMIT: Neon Managed Better Auth has no TOTP MFA yet (roadmap).
   The emailed code gates this UI and no data/JWT is fetched before it passes,
   but a stolen password could call the Data API directly. Enforce true MFA
   with Cloudflare Access in front of admin.kamakshihandlooms.com (README). */
let idleTimer,loginMsgTimer,sessionRefreshTimer=null,lastActivityWrite=0;
const SESSION_KEY='kamakshi-session-v2';
const idleMs=()=>(cfg.SESSION_IDLE_MINUTES||30)*60000;
/* Session persistence: the Better Auth session token (+ refresh token if the
   server ever issues one) is kept in localStorage ONLY after the emailed-code
   step-up passes, so a refresh restores the portal without re-login but a
   refresh mid-OTP cannot bypass the code. The 30-min idle lock still applies:
   lastActivity is stored with the session and checked on boot, on activity,
   and on tab re-focus. Sign-out/idle-lock wipes storage and revokes server-side.
   Trade-off (README): localStorage is readable by any script on this origin,
   unlike an HTTP-only cookie — acceptable here because the portal is a single
   static origin with no third-party scripts, and RLS+allowlist still gate data. */
function persistSession(){
 if(demo||!sessionToken)return;
 try{localStorage.setItem(SESSION_KEY,JSON.stringify(
  {token:sessionToken,refreshToken:refreshToken||undefined,
   email:user?.email||'',lastActivity:lastActivity||Date.now()}));}catch(e){}
}
function clearStoredSession(){
 try{localStorage.removeItem(SESSION_KEY);}catch(e){}
 try{sessionStorage.removeItem('kamakshi-session');}catch(e){} // legacy key
}
function readStoredSession(){
 try{const s=JSON.parse(localStorage.getItem(SESSION_KEY));
  return s&&s.token?s:null;}catch(e){return null}
}
function touchActivity(){
 lastActivity=Date.now();
 if(lastActivity-lastActivityWrite>15000){lastActivityWrite=lastActivity;persistSession();}
}
function setPasswordVisibility(button,show){
 const input=document.getElementById(button.dataset.target||'');
 if(!input)return;
 input.type=show?'text':'password';
 button.setAttribute('aria-pressed',String(show));
 button.setAttribute('aria-label',show?'Hide password':'Show password');
 button.title=show?'Hide password':'Show password';
}
function resetPasswordVisibility(){
 document.querySelectorAll('[data-password-toggle]').forEach(button=>setPasswordVisibility(button,false));
}
document.querySelectorAll('[data-password-toggle]').forEach(button=>{
 button.addEventListener('click',()=>{
  setPasswordVisibility(button,button.getAttribute('aria-pressed')!=='true');
 });
});
function clearAuthFields(){
 resetPasswordVisibility();
 ['#name','#email','#password','#totp'].forEach(sel=>{const el=$(sel);if(el)el.value='';});
 if(document.activeElement&&document.activeElement.blur)document.activeElement.blur();
}
function armIdle(){
 clearTimeout(idleTimer);
 if(!lastActivity)lastActivity=Date.now();
 const remaining=idleMs()-(Date.now()-lastActivity);
 idleTimer=setTimeout(()=>{
  if(Date.now()-lastActivity>=idleMs())lock('Locked after idle timeout.');
  else armIdle(); // activity happened in another tab / timer fired early
 },Math.max(1000,remaining));
}
['click','keydown','touchstart'].forEach(ev=>addEventListener(ev,()=>{
 if($('#app').hidden)return;
 if(user&&lastActivity&&Date.now()-lastActivity>=idleMs()){lock('Locked after idle timeout.');return}
 touchActivity();armIdle();
},{passive:true}));
addEventListener('visibilitychange',()=>{
 if(document.hidden||$('#app').hidden||!user)return;
 if(lastActivity&&Date.now()-lastActivity>=idleMs())lock('Locked after idle timeout.');
 else armIdle();
});
/* Re-validate (and server-side refresh) the session every 10 min while open:
   GET /get-session returns {session:{token,expiresAt},user} and extends the
   session when Better Auth's updateAge is reached. Failure = session revoked
   or expired server-side, so lock rather than show stale data. */
function armSessionRefresh(){
 clearTimeout(sessionRefreshTimer);
 if(demo||!user)return;
 sessionRefreshTimer=setTimeout(async()=>{
  try{await validateSession();armSessionRefresh();}
  catch(e){lock('Session expired. Sign in again.');}
 },10*60000);
}
async function validateSession(){
 const d=await authFetch('/get-session',{method:'GET'});
 const sess=d?.session,usr=d?.user;
 if(!sess||!usr)throw new Error('No active session');
 if(sess.expiresAt&&new Date(sess.expiresAt).getTime()<=Date.now())
  throw new Error('Session expired');
 user=usr;
 if(sess.token)sessionToken=sess.token; // adopt rotated/refreshed token
 persistSession();
 return d;
}
async function lock(msg){
 if(!demo){try{await authFetch('/sign-out',{method:'POST',body:'{}'})}catch(e){}}
 user=null;role='admin';currentPartnerId=null;currentPartner=null;previewingPartner=false;
 sessionToken='';refreshToken='';jwtCache={token:'',exp:0};otpPending=false;lastActivity=0;
 clearTimeout(idleTimer);clearTimeout(sessionRefreshTimer);clearTimeout(jwtRefreshTimer);
 clearStoredSession();
 $('#app').hidden=true;$('#login').hidden=false;setAuthMode('signin',msg||'');clearAuthFields();
}
$('#lock-btn').onclick=()=>{audit('Signed out / locked');lock('')}
/* Role routing: admin allowlist -> full portal. Otherwise the account must
   match an invited partner_users row (exact email); partner_claim_login()
   links the auth user on first login. No row / disabled = no access. */
async function resolveRole(){
 if(demo){role='admin';currentPartnerId=null;currentPartner=null;return true}
 if(allowlisted(user?.email)){role='admin';currentPartnerId=null;currentPartner=null;tab='Dashboard';return true}
 try{
  const claimed=await dataFetch('/rpc/partner_claim_login',{method:'POST',headers:{Prefer:'return=representation'},body:'{}'});
  const login=Array.isArray(claimed)?claimed[0]:claimed;
  if(login&&login.partner_id&&login.status!=='disabled'){
   role='weaver';currentPartnerId=login.partner_id;tab='My Pieces';
   DB.partner_users=[login];
   const partners=await dataFetch('/weavers?select=*').catch(()=>null);
   if(partners)DB.weavers=partners;
   currentPartner=partnerById(currentPartnerId)||{id:currentPartnerId,name:login.display_name||'Partner'};
   return true;
  }
 }catch(err){console.warn('partner claim failed',err)}
 return false;
}
async function enterApp(){
 const ok=await resolveRole();
 if(!ok){await lock('This account is not invited. Ask Kamakshi Handlooms to invite this exact email in the Partners module.');return}
 clearAuthFields();$('#login').hidden=true;$('#app').hidden=false;$('#boot').style.display='none';
 $('#who').textContent=demo?'Demo mode (empty)':
  role==='weaver'?(currentPartner?.name||'Partner')+' · '+(user?.email||''):(user?.email||'');
 touchActivity();persistSession(); // persistSession no-ops in demo
 render();armIdle();armSessionRefresh();syncFromNeon(); }
function allowlisted(email){
 return !cfg.ADMIN_EMAIL||String(email||'').toLowerCase()===cfg.ADMIN_EMAIL.toLowerCase();
}
/* First-admin creation: UI gate is convenience only — the DB admin_allowlist
   + RLS are the real protection, so a non-admin account gains no data access.
   Endpoints (Neon Managed Better Auth / Better Auth email-otp plugin):
   POST /sign-up/email {name,email,password} -> verification code emailed
   POST /email-otp/verify-email {email,otp}  -> email verified
   POST /email-otp/send-verification-otp {email,type:'email-verification'} -> resend */
let authMode='signin'; // 'signin' | 'signup' | 'verify'
function setAuthMode(mode,msg){
 authMode=mode;otpPending=false;$('#totp').value='';resetPasswordVisibility();
 $('#name-wrap').hidden=mode!=='signup';
 $('#name').required=mode==='signup';
 $('#password-wrap').hidden=mode==='verify';
 $('#password').required=mode!=='verify';
 $('#password').autocomplete='new-password';$('#email').autocomplete='off';$('#name').autocomplete='off';
 $('#totp-wrap').hidden=mode!=='verify';
 $('#email').readOnly=mode==='verify';
 $('#resend-btn').hidden=mode!=='verify';
 $('#mfa-enrol').hidden=true;
  $('#login-btn').textContent=mode==='signup'?'Create account':mode==='verify'?'Verify email':'Sign in securely';
 $('#auth-toggle').textContent=mode==='signin'?'First time? Create account (admin / invited weaver)':'Already have an account? Sign in';
 $('#mode-banner').textContent=demo?$('#mode-banner').textContent:
   mode==='signup'?'Create your account with the exact email Kamakshi Handlooms invited (admin or weaver). Accounts without an invite get no access — database RLS enforces this.':
   mode==='verify'?'Enter the 6-digit verification code emailed to you.':
   'Secure sign-in: password + emailed code required.';
 $('#mode-banner').hidden=!$('#mode-banner').textContent.trim();
 if(msg!==undefined){
  clearTimeout(loginMsgTimer);$('#login-msg').textContent=msg;
  // Transient lock notices must not linger on the signed-out screen.
  if(/^(Signed out\.|Locked after idle timeout\.)$/.test(msg))
   loginMsgTimer=setTimeout(()=>{if($('#login-msg').textContent===msg)$('#login-msg').textContent='';},4000);
 }
}
$('#auth-toggle').onclick=e=>{e.preventDefault();setAuthMode(authMode==='signin'?'signup':'signin','');};
$('#resend-btn').onclick=async()=>{
 const email=$('#email').value.trim();if(!email)return;
 try{await authFetch('/email-otp/send-verification-otp',{method:'POST',body:JSON.stringify({email,type:'email-verification'})});
  $('#login-msg').textContent='New verification code emailed to '+email+'.';}
 catch(err){$('#login-msg').textContent='Could not resend code. Wait a minute and try again.';}
};
$('#login-form').onsubmit=async e=>{
 e.preventDefault();$('#login-msg').textContent='';
 if(demo){$('#login-msg').textContent='Demo mode: use “Enter demo” below. Add Neon URLs in config.js for real login (see README).';return}
 const email=$('#email').value.trim(),password=$('#password').value,code=$('#totp').value.trim();
 const btn=$('#login-btn');btn.disabled=true;
 try{
  if(authMode==='signup'){
   const name=$('#name').value.trim();
   if(!name){$('#login-msg').textContent='Enter your full name.';return}
   if(password.length<8){$('#login-msg').textContent='Use a password of at least 8 characters.';return}
   const d=await authFetch('/sign-up/email',{method:'POST',body:JSON.stringify({name,email,password})});
   if(d?.user?.emailVerified){
    setAuthMode('signin','Account created. Sign in with your password; a code will be emailed as the second step.');
    $('#email').value=email;return;
   }
   setAuthMode('verify','Account created. Enter the 6-digit verification code emailed to '+email+'.');
   $('#email').value=email;$('#totp').focus();return;
  }
  if(authMode==='verify'){
   if(!code){$('#login-msg').textContent='Enter the 6-digit verification code emailed to you.';return}
   await authFetch('/email-otp/verify-email',{method:'POST',body:JSON.stringify({email,otp:code})});
   // Verification may establish a session; end it so entry still requires
   // the full password + emailed-code sign-in flow.
   try{await authFetch('/sign-out',{method:'POST',body:'{}'})}catch(e){}
   user=null;sessionToken='';refreshToken='';clearStoredSession();
   setAuthMode('signin','Email verified. Now sign in with your password; a fresh code will be emailed as the second step.');
   $('#email').value=email;$('#password').value='';$('#password').focus();return;
  }
  if(otpPending){
   if(!code){$('#login-msg').textContent='Enter the 6-digit code emailed to you.';return}
   await authFetch('/email-otp/check-verification-otp',{method:'POST',body:JSON.stringify({email,otp:code,type:'sign-in'})});
   otpPending=false;$('#mfa-enrol').hidden=true;
   audit('Sign-in (password + email code verified)');enterApp();return;
  }
  const d=await authFetch('/sign-in/email',{method:'POST',body:JSON.stringify({email,password})});
  user=d?.user||{email};
  // Memory only until the emailed code passes — enterApp() persists it.
  if(d?.token)sessionToken=d.token;
  refreshToken=d?.refreshToken||d?.refresh_token||d?.session?.refreshToken||'';
  if(cfg.REQUIRE_EMAIL_OTP_STEPUP!==false){
   await authFetch('/email-otp/send-verification-otp',{method:'POST',body:JSON.stringify({email,type:'sign-in'})});
   otpPending=true;$('#totp-wrap').hidden=false;$('#mfa-enrol').hidden=false;
   $('#login-msg').textContent='Password accepted. Enter the 6-digit code emailed to '+email+', then press Sign in again.';
   return;
  }
  audit('Sign-in (password only — step-up disabled in config)');enterApp();
 }catch(err){
  if(authMode==='signup')$('#login-msg').textContent='Account creation failed: '+(err.message||'check details and try again')+'. If the account already exists, use Sign in.';
  else if(authMode==='verify')$('#login-msg').textContent='Verification code invalid or expired. Use Resend verification code and try again.';
  else if(otpPending)$('#login-msg').textContent='Code invalid or expired. Check email and try again.';
  else if(/verif/i.test(err.message||'')){
   // Account exists but email not verified yet (e.g. sign-up was interrupted).
   try{await authFetch('/email-otp/send-verification-otp',{method:'POST',body:JSON.stringify({email,type:'email-verification'})});}catch(e){}
   setAuthMode('verify','This email is not verified yet. Enter the 6-digit verification code emailed to '+email+'.');
   $('#email').value=email;
  }
   else $('#login-msg').textContent='Sign-in failed. Check email/password, trusted domain in Neon, and config URLs. First time? Use “Create account” below with your invited email.';
 }finally{btn.disabled=false;}
};
$('#demo-btn').onclick=()=>{audit('Entered demo mode');enterApp();};

/* ---------- boot ---------- */
(async()=>{
 clearAuthFields();
 $('#boot').style.display='none';$('#login').hidden=false;
 if(demo){$('#mode-banner').innerHTML='<b>Demo mode</b> — Neon not connected yet. Empty data — no demo numbers. See README to go live securely.';
   $('#mode-banner').hidden=false;$('#demo-btn').hidden=false;}
 else{
   setAuthMode('signin','');clearAuthFields();
   // Restore a persisted session (stored only after OTP step-up passed) so
   // refresh/reopen within the idle window goes straight to the dashboard.
   // Idle-expired or server-invalid sessions fall back to full sign-in.
   const stored=readStoredSession();
   if(stored){
    if(!stored.lastActivity||Date.now()-stored.lastActivity>=idleMs()){
     sessionToken=stored.token; // so lock() can revoke it server-side
     await lock('Locked after idle timeout.');
    }else{
     sessionToken=stored.token;refreshToken=stored.refreshToken||'';
     lastActivity=stored.lastActivity;
     try{await validateSession();audit('Session restored on refresh');enterApp();}
     catch(e){await lock('');}
    }
   }
 }
 // Defeat browser autofill / bfcache restore repopulating credentials.
 setTimeout(()=>{if(!$('#login').hidden&&authMode==='signin'&&!otpPending)clearAuthFields();},300);
 addEventListener('pageshow',()=>{if(!$('#login').hidden&&authMode==='signin'&&!otpPending)clearAuthFields();});
})();
