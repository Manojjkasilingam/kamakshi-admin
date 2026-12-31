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
let user=null, demo=!CONFIGURED, sessionToken='', refreshToken='', jwtCache={token:'',exp:0}, otpPending=false, lastActivity=0;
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
/* ---------- auto-generated document codes ----------
   Every code is PREFIX-YEAR-SEQUENCE (INV-2027-0001). Sequence is the max
   of existing records and a persisted counter, so deleting a record does
   not cause its number to be reused on this device. Codes stay editable;
   uniqueness is validated before save. */
const CODE_PREFIX={order:'ORD',quotation:'QT',proforma:'QT',invoice:'INV',credit:'CN',debit:'DN',
 challan:'DC',payout:'PAY',receipt:'RCPT',po:'PO',grn:'GRN',batch:'BATCH',return:'RET',rto:'RTO',
 expense:'EXP',settlement:'STL',weaver:'WVR'};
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
 weavers:[],purchase_orders:[],grns:[],batches:[],invoices:[],returns:[],audit:[],stock_adjustments:[],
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
function productExportRows(){return DB.products.map(p=>{const{photo_url,image,...rest}=p;
 return{...rest,photo_url:/^https?:\/\//i.test(photo_url||image||'')?(photo_url||image):(photo_url||image?'uploaded picture (stored in portal)':'')}})}
function recordStockAdjustment(p,delta,reason,location){
 const adj={id:'sa'+Date.now()+Math.random(),date:today(),sku:p.sku,product:p.name,delta,reason:reason||'Manual adjustment',
  location:location||p.weaver||'',stock_after:p.stock};
 DB.stock_adjustments=DB.stock_adjustments||[];DB.stock_adjustments.unshift(adj);
 audit(`Stock ${delta>0?'+':''}${delta} ${p.sku} — ${adj.reason}${adj.location?' @ '+adj.location:''}`);
 pushStockAdjustment(p,adj);return adj;
}
async function pushStockAdjustment(p,adj){
 if(demo)return;
 try{await dataFetch('/stock_adjustments',{method:'POST',body:JSON.stringify({
  product_id:/^[0-9a-f-]{36}$/i.test(p.id||'')?p.id:null,delta:adj.delta,
  reason:`${adj.sku} · ${adj.reason}${adj.location?' @ '+adj.location:''}`})});}
 catch(err){console.warn('Neon stock adjustment sync failed',err);}
}

/* ---------- modules ---------- */
const TABS=['Dashboard','Products','Inventory','Order Pipeline','Orders','Sales Ledger','Sales Report','Collections','Accounting','Invoices','Reconcile','Weaver Ledger','GST & Returns','Audit Log','Security'];
let tab='Dashboard';
function renderTabs(){$('#tabs').innerHTML=TABS.map(t=>`<button data-tab="${t}" class="${t===tab?'active':''}">${t}</button>`).join('');
 $$('#tabs button').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;render()});}
function exceptions(){
 const ex=[];
 DB.orders.filter(o=>o.stage==='NDR').forEach(o=>ex.push(['NDR — call customer',o.no]));
 DB.orders.filter(o=>['New','QC Photo Pending'].includes(o.stage)).forEach(o=>ex.push(['Dispatch SLA at risk',o.no+' · '+o.stage]));
 DB.orders.filter(o=>o.stage==='Payout Due').forEach(o=>ex.push(['Weaver payout due (T+7)',o.no]));
 DB.products.filter(p=>p.stock<=DB.settings.low_stock).forEach(p=>ex.push(['Low stock',p.name+' · '+p.stock+' left']));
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
 ${[['name','Name'],['price','Price ₹'],['compare_price','Compare price ₹'],['colour','Colour'],['border','Border'],['fabric','Fabric'],['weaver','Weaver / Society'],['origin','Origin village'],['stock','Stock qty']].map(([k,l])=>`<label>${l}<input name="${k}" value="${esc(p[k]??'')}" ${['price','compare_price','stock'].includes(k)?'type="number"':''} required></label>`).join('')}
 <label>Occasion court<select name="court">${COURTS.map(c=>`<option ${p.court===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Weave<select name="weave" id="pf-weave">${WEAVES.map(c=>`<option ${startWeave===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Zari (honest label)<select name="zari">${['Real zari (certified)','Tested zari','Imitation zari (labelled)','No zari'].map(c=>`<option ${p.zari===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <label>Status<select name="status">${['draft','published','sold_out'].map(c=>`<option ${p.status===c?'selected':''}>${c}</option>`).join('')}</select></label>
 <div class="pic-field"><span class="pic-label">Product picture</span>
  <div id="pf-drop" class="dropzone" tabindex="0" role="button" aria-label="Upload product picture">
   <div id="pf-preview">${productImage(p)?`<img class="pic-preview" src="${esc(productImage(p))}" alt="Product picture preview">`:'<span class="muted">No picture yet</span>'}</div>
   <p class="small">Drag &amp; drop a picture here, or <b>click to choose a file</b>.<br>
   <small class="hint">Resized automatically to max 1200px and compressed, so phone photos are fine.</small></p>
   <input type="file" id="pf-file" accept="image/*" hidden>
  </div>
  <label>…or paste a picture URL<input name="photo_url" id="pf-photo-url" value="${esc(/^https?:\/\//i.test(productImage(p))?productImage(p):'')}" placeholder="https://…" autocomplete="off"></label>
  <button type="button" class="small" id="pf-remove-pic" ${productImage(p)?'':'hidden'}>Remove picture</button>
  <small class="field-error" id="pf-pic-error" role="alert" hidden></small></div>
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
 $('#pf').onsubmit=e=>{e.preventDefault();
  skuInput.value=skuInput.value.trim().toUpperCase();
  if(!checkSku()){skuInput.focus();return}
  const f=new FormData(e.target);const d=Object.fromEntries(f);
  ['price','compare_price','stock'].forEach(k=>d[k]=Number(d[k]));
  ['featured_finest','featured_rail','featured_court'].forEach(k=>d[k]=f.has(k));
  d.photo_url=uploadedImage||String(d.photo_url||'').trim();delete d.image;
  if(p.id)Object.assign(p,d);else DB.products.unshift({id:'p'+Date.now(),reserved:0,sold:0,gi:'Pending verification',handloom_mark:'Pending',...d});
  audit((p.id?'Edited':'Added')+' product '+d.name);saveDB();pushProduct(p.id?p:DB.products[0]);$('#modal').hidden=true;render();};
}
function viewInventory(){
 return `<h2>Inventory — consignment stock held by partner</h2><p class="muted">Available = stock − reserved. Low-stock threshold: ${DB.settings.low_stock}.</p>
 <div class="toolbar"><button class="small" id="inv-add-product">+ Add product</button>
 <button class="small" id="inv-adjust">+ Add stock adjustment</button>
 <button class="small" id="exp-inventory">Export CSV</button>
 <label class="small">Import CSV <input type="file" id="imp-inventory" accept=".csv" style="width:auto"></label></div>
 <p class="small muted">Import CSV columns: sku, stock (updates stock for matching SKUs; new SKUs are added as draft products with name/price if supplied).</p>
 ${table(['Picture','SKU','Piece','Stock','Reserved','Available','Sold','Held by','Alert','Adjust'],
 DB.products.map(p=>`<tr><td>${thumbHtml(p)}</td><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td>${p.stock}</td><td>${p.reserved||0}</td><td><b>${p.stock-(p.reserved||0)}</b></td><td>${p.sold||0}</td><td>${esc(p.weaver)}</td>
 <td>${p.stock<=DB.settings.low_stock?'<span class="tag bad">Low stock</span>':'<span class="tag ok">OK</span>'}</td>
 <td><button class="small" data-adj="${p.id}:1">+1</button> <button class="small" data-adj="${p.id}:-1">−1</button></td></tr>`),'No products yet — add your first piece')}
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
 return `<h2>Order Pipeline</h2><p class="muted">16 stages · SLA: dispatch in 24–48h · payout T+7 after delivery + return window. Click an order to advance / view timeline.</p>
 <h3>Exceptions</h3>${table(['Type','Detail'],exceptions().map(e=>`<tr><td>${esc(e[0])}</td><td>${esc(e[1])}</td></tr>`),'No exceptions — all clear.')}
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
 <h4>Timeline</h4><p class="small">Order placed ${esc(o.date)} → current stage: <b>${esc(o.stage)}</b>. Every stage change is written to the Audit Log${demo?' (demo)':' and order_events table'}.</p>`);
 $('#o-save').onclick=()=>{o.stage=$('#o-stage').value;o.courier=$('#o-courier').value;o.awb=$('#o-awb').value;o.payment_status=$('#o-pay').value;
  audit(`Order ${o.no} → ${o.stage}`);saveDB();pushOrderStage(o);$('#modal').hidden=true;render();};
}
function viewOrders(){
 return `<h2>Orders</h2><div class="toolbar"><button class="small" id="add-order">+ Add order</button><button class="small" id="exp-orders">Export CSV</button></div>
 ${table(['Order','Date','Customer','Channel','Piece','Net','Payment','Stage','AWB',''],
 DB.orders.map(o=>`<tr><td>${esc(o.no)}</td><td>${esc(o.date)}</td><td>${esc(o.customer)}</td><td>${esc(o.channel)}</td><td>${esc(o.product)} ×${o.qty}</td><td>${INR(orderMath(o).net)}</td><td>${esc(o.payment)}/${esc(o.payment_status)}</td><td>${esc(o.stage)}</td><td>${esc(o.awb||'—')}</td><td><button class="small" data-order="${o.id}">Open</button></td></tr>`),'No orders yet.')}`;
}
function viewLedger(){
 const rows=DB.orders.map(o=>{const m=orderMath(o);return{o,m}});
 return `<h2>Sales Ledger</h2><p class="muted">CM1 = taxable (ex-GST) − weaver cost. CM2 = CM1 − fees. GST is never counted as margin.</p>
 <div class="toolbar"><button class="small" id="exp-ledger">Export CSV</button></div>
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
 <h3>Settings</h3><p>Margin floor ${DB.settings.margin_pct}% · GST ${DB.settings.gst_rate}% · Payout T+${DB.settings.payout_days} · Low stock ≤ ${DB.settings.low_stock} <span class="muted">(editable in DB settings table when live)</span></p>`;
}
function amountWords(n){return INR(n)+' only (amount in words to be finalised with CA-approved format at launch)'}
function viewInvoices(){
 return `<h2>Invoicing & Billing</h2><p class="muted">GST tax invoice / proforma / credit note / delivery challan / weaver payout statement / receipt. Seller GSTIN + IRN fields are placeholders until registration — do not issue live tax invoices until CA confirms.</p>
 <div class="toolbar"><select id="inv-order">${DB.orders.length?DB.orders.map(o=>`<option value="${o.id}">${esc(o.no)} — ${esc(o.customer)}</option>`).join(''):'<option value="">No orders yet</option>'}</select>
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
 return `<h2>Settlement Reconciliation</h2><p class="muted">Order → payment → settlement → bank. Fees, GST on fees, TCS/TDS, short/excess and unmatched ageing.</p>
 <div class="toolbar"><button class="small" id="add-settle">+ Add settlement</button><button class="small" id="exp-settle">Export CSV</button>
 <label class="small">Import settlement CSV <input type="file" id="imp-settle" accept=".csv" style="width:auto"></label></div>
 ${table(['Ref','Date','Source','Order','Gross','Fees','GST on fees','TCS','Net credited','UTR','Status'],
 DB.settlements.map(s=>`<tr><td>${esc(s.ref||'—')}</td><td>${esc(s.date)}</td><td>${esc(s.source)}</td><td>${esc(s.order)}</td><td>${INR(s.gross)}</td><td>${INR(s.fees)}</td><td>${INR(s.gst_on_fees)}</td><td>${INR(s.tcs)}</td><td><b>${INR(s.net)}</b></td><td>${esc(s.utr||'—')}</td><td><span class="tag ${s.status==='Matched'?'ok':'warn'}">${esc(s.status)}</span></td></tr>`),'No settlements yet.')}
 <h3>Unmatched orders (no settlement yet)</h3>${table(['Order','Net','Payment'],DB.orders.filter(o=>!DB.settlements.some(s=>s.order===o.no)).map(o=>`<tr><td>${esc(o.no)}</td><td>${INR(orderMath(o).net)}</td><td>${esc(o.payment)}/${esc(o.payment_status)}</td></tr>`),'Nothing unmatched.')}`;
}
function viewWeaver(){
 return `<h2>Weaver / Society Ledger</h2><p class="muted">Consignment partners, PO → GRN → supplier invoice three-way match, advances, payables ageing, payout statements.</p>
 <div class="toolbar"><button class="small" id="add-weaver">+ Add partner</button><button class="small" id="add-po">+ Add purchase order</button><button class="small" id="add-grn">+ Add GRN (goods received)</button></div>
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
 <h3>Batches / lots</h3>${table(['Batch code','Date','SKU','Supplier','Qty'],(DB.batches||[]).map(b=>`<tr><td>${esc(b.code)}</td><td>${esc(b.date)}</td><td>${esc(b.sku)}</td><td>${esc(b.supplier)}</td><td>${esc(b.qty)}</td></tr>`),'No batches yet.')}
 <p class="muted">Batch/lot traceability: supplier → batch → SKU → order. GST filing figures must be reconciled with your CA — this portal is an operations record, not a filing.</p>`;
}
function viewAudit(){
 return `<h2>Audit Log</h2><p class="muted">Every login, edit, export and stage change. In live mode this table is append-only (no update/delete policies).</p>
 ${table(['When','Actor','Action'],DB.audit.map(a=>`<tr><td>${esc(new Date(a.at).toLocaleString('en-IN'))}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td></tr>`),'No audit entries yet.')}`;
}
function viewSecurity(){
 return `<h2>Security</h2><div class="grid2">
 <div class="card"><b style="font-size:1.1rem">How this portal is protected</b><ul>
 <li>Email + password + <b>emailed one-time code</b> step-up (Neon Managed Auth TOTP MFA is roadmap-only; add Cloudflare Access in front for enforced MFA until it ships)</li>
 <li><b>Single-admin allowlist</b> — only your email can pass RLS</li>
 <li><b>Row Level Security</b> on every table; public/anon reads <i>only</i> published products</li>
 <li>Orders, ledger, margins, payouts: admin-only, never public</li>
 <li>No secrets in code — public Neon Auth/Data API URLs only; connection string &amp; database password never in browser</li>
 <li>Separate Neon project (isolated from FitBuddies/Ashvions)</li>
 <li>noindex/nofollow + robots disallow; unlinked subdomain</li>
 <li>30-minute idle auto-lock; append-only audit log</li></ul></div>
 <div class="card"><b style="font-size:1.1rem">Current mode</b><p>${demo?'<span class="tag warn">DEMO</span> config.js is empty, so empty demo data only, stored in this browser. Follow README to connect Neon and go live securely.':'<span class="tag ok">LIVE</span> Connected to Neon with RLS. Signed in as '+esc(user?.email||'')}</p>
 <p class="small muted">Backups: Neon free tier has up to 6-hour instant restore; export CSVs regularly and upgrade before real orders if longer history is needed. If a device is lost: change password and revoke sessions in Neon Console → Auth.</p></div></div>`;
}
const VIEWS={'Dashboard':viewDashboard,'Products':viewProducts,'Inventory':viewInventory,'Order Pipeline':viewPipeline,'Orders':viewOrders,'Sales Ledger':viewLedger,'Sales Report':viewReport,'Collections':viewCollections,'Accounting':viewAccounting,'Invoices':viewInvoices,'Reconcile':viewReconcile,'Weaver Ledger':viewWeaver,'GST & Returns':viewGstReturns,'Audit Log':viewAudit,'Security':viewSecurity};
function render(){
 renderTabs();$('#main').innerHTML=VIEWS[tab]();saveDB();
 if(tab==='Products'){productRows();$('#q').oninput=productRows;$('#f-status').onchange=productRows;
  $('#add-product').onclick=()=>productForm();$('#exp-products').onclick=()=>exportCSV('kamakshi-products.csv',productExportRows());
  $('#imp-products').onchange=async e=>{const rows=parseCSV(await e.target.files[0].text());rows.forEach(r=>{if(!r.sku||skuTaken(r.sku))r.sku=nextSku(r.weave||WEAVES[0]);bumpCounter(r.sku);DB.products.unshift({id:'p'+Date.now()+Math.random(),reserved:0,sold:0,status:'draft',...r,price:Number(r.price||0),stock:Number(r.stock||0)})});audit('Imported '+rows.length+' products CSV');saveDB();render()};}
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
  $$('#main [data-adj]').forEach(b=>b.onclick=()=>{const[id,d]=b.dataset.adj.split(':');
   const p=DB.products.find(x=>x.id===id);if(!p)return;
   const applied=Math.max(Number(d),-num(p.stock));if(!applied)return;
   p.stock=num(p.stock)+applied;recordStockAdjustment(p,applied,'Quick adjustment',p.weaver);
   saveDB();pushProduct(p);render()});}
 if(tab==='Order Pipeline'||tab==='Orders')$$('#main [data-order]').forEach(b=>b.onclick=()=>orderModal(DB.orders.find(o=>o.id===b.dataset.order)));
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
  $('#add-weaver').onclick=()=>{simpleForm('Add partner',codeField('Partner code','weaver')+
   `<label>Name<input name="name" required></label><label>Type<select name="type"><option>Society</option><option>Weaver</option><option>Supplier</option></select></label>
    <label>Place<input name="place" required></label><label>Terms<input name="terms" value="Consignment · payout T+7" required></label>`,d=>{
   const code=wire.value();if(!wire.check()){$('#f-code').focus();return}bumpCounter(code);
   DB.weavers.unshift({id:'w'+Date.now(),code,name:d.name,type:d.type,place:d.place,terms:d.terms,balance_due:0});
   audit('Added partner '+code+' '+d.name);saveDB();$('#modal').hidden=true;render()});
   var wire=wireCode('weaver');};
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
 try{
  const [prods,ords]=await Promise.all([
    dataFetch('/products?select=*&order=sort_order.asc'),
    dataFetch('/orders?select=*&order=order_date.desc')]);
  DB.products=(prods||[]).filter(p=>!p.illustrative).map(p=>({...p,gi:p.gi_status}));
  DB.orders=(ords||[]).filter(o=>!o.illustrative).map(o=>({...o,no:o.order_no,date:o.order_date,product:o.order_no,qty:1,payment:o.payment_method}));
  await dataFetch('/audit_log',{method:'POST',body:JSON.stringify({actor:user?.email,action:'Portal data sync'})});
  $('#sync-state').textContent='';
  render();
 }catch(err){$('#sync-state').textContent='Sync issue — tell Flint: '+(err.message||err);}
}
async function pushProduct(p){
 if(demo)return;
 const row={sku:p.sku,name:p.name,price:p.price,compare_price:p.compare_price||null,court:p.court,weave:p.weave,
  fabric:p.fabric,zari:p.zari,border:p.border,colour:p.colour,stock:p.stock,reserved:p.reserved||0,sold:p.sold||0,
  weaver:p.weaver,origin:p.origin,gi_status:p.gi||'Pending verification',handloom_mark:p.handloom_mark||'Pending',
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
function clearAuthFields(){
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
 if(!allowlisted(usr.email))throw new Error('Not on admin allowlist');
 user=usr;
 if(sess.token)sessionToken=sess.token; // adopt rotated/refreshed token
 persistSession();
 return d;
}
async function lock(msg){
 if(!demo){try{await authFetch('/sign-out',{method:'POST',body:'{}'})}catch(e){}}
 user=null;sessionToken='';refreshToken='';jwtCache={token:'',exp:0};otpPending=false;lastActivity=0;
 clearTimeout(idleTimer);clearTimeout(sessionRefreshTimer);clearTimeout(jwtRefreshTimer);
 clearStoredSession();
 $('#app').hidden=true;$('#login').hidden=false;setAuthMode('signin',msg||'');clearAuthFields();
}
$('#lock-btn').onclick=()=>{audit('Signed out / locked');lock('')}
function enterApp(){ clearAuthFields();$('#login').hidden=true;$('#app').hidden=false;$('#boot').style.display='none';
 $('#who').textContent=demo?'Demo mode (empty)':(user?.email||'');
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
 authMode=mode;otpPending=false;$('#totp').value='';
 $('#name-wrap').hidden=mode!=='signup';
 $('#name').required=mode==='signup';
 $('#password-wrap').hidden=mode==='verify';
 $('#password').required=mode!=='verify';
 $('#password').autocomplete='new-password';$('#email').autocomplete='off';$('#name').autocomplete='off';
 $('#totp-wrap').hidden=mode!=='verify';
 $('#email').readOnly=mode==='verify';
 $('#resend-btn').hidden=mode!=='verify';
 $('#mfa-enrol').hidden=true;
 $('#login-btn').textContent=mode==='signup'?'Create admin account':mode==='verify'?'Verify email':'Sign in securely';
 $('#auth-toggle').textContent=mode==='signin'?'First time? Create admin account':'Already have the admin account? Sign in';
 $('#mode-banner').textContent=demo?$('#mode-banner').textContent:
   mode==='signup'?'Create the first admin account. Only the designated admin email is accepted here; database allowlist + RLS enforce access.':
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
   if(!allowlisted(email)){$('#login-msg').textContent='Only the designated admin email can create the first admin account here. Other accounts have no portal access.';return}
   const name=$('#name').value.trim();
   if(!name){$('#login-msg').textContent='Enter your full name.';return}
   if(password.length<8){$('#login-msg').textContent='Use a password of at least 8 characters.';return}
   const d=await authFetch('/sign-up/email',{method:'POST',body:JSON.stringify({name,email,password})});
   if(d?.user?.emailVerified){
    setAuthMode('signin','Admin account created. Sign in with your password; a code will be emailed as the second step.');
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
   audit('Admin sign-in (password + email code verified)');enterApp();return;
  }
  if(!allowlisted(email)){$('#login-msg').textContent='This account is not on the admin allowlist.';return}
  const d=await authFetch('/sign-in/email',{method:'POST',body:JSON.stringify({email,password})});
  user=d?.user||{email};
  // Memory only until the emailed code passes — enterApp() persists it.
  if(d?.token)sessionToken=d.token;
  refreshToken=d?.refreshToken||d?.refresh_token||d?.session?.refreshToken||'';
  if(!allowlisted(user.email)){await lock('This account is not on the admin allowlist.');return}
  if(cfg.REQUIRE_EMAIL_OTP_STEPUP!==false){
   await authFetch('/email-otp/send-verification-otp',{method:'POST',body:JSON.stringify({email,type:'sign-in'})});
   otpPending=true;$('#totp-wrap').hidden=false;$('#mfa-enrol').hidden=false;
   $('#login-msg').textContent='Password accepted. Enter the 6-digit code emailed to '+email+', then press Sign in again.';
   return;
  }
  audit('Admin sign-in (password only — step-up disabled in config)');enterApp();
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
  else $('#login-msg').textContent='Sign-in failed. Check email/password, trusted domain in Neon, and config URLs. First time? Use “Create admin account” below.';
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
