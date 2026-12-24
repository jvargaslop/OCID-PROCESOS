(function(){
"use strict";

/* ============================================================
   1. CONEXIÓN A SUPABASE (base de datos + autenticación + archivos en la nube)
   ------------------------------------------------------------
   Esta versión ya NO guarda los datos en el navegador (IndexedDB).
   Todo vive en tu proyecto de Supabase, así que los 2-5 usuarios
   ven la misma información en tiempo real, desde cualquier equipo,
   siempre que haya conexión a internet.
   ============================================================ */
const SUPABASE_URL = "https://ntuunyaqxqcylfthzfoo.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_fPHIAnrSmkoE0vkA9r7Hqw_pOJ0O5ca";
const DOCS_BUCKET = "documentos";

const sbClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ¿Llegó por el enlace del correo de "olvidé mi contraseña"? Supabase borra ese dato de la
// dirección al procesarlo, por eso se detecta aquí, al inicio (y también por el evento).
let RECOVERY_MODE = /[#&?]type=recovery/.test(location.hash + location.search);
sbClient.auth.onAuthStateChange((event)=>{ if(event === "PASSWORD_RECOVERY") RECOVERY_MODE = true; });

// Nombre de "store" (como en IndexedDB) -> nombre real de la tabla en Postgres
const STORE_TABLE = {
  processes: "processes",
  actuaciones: "actuaciones",
  documentos: "documentos",
  personas: "personas",
  notas_items: "notas_items",
  tareas: "tareas",
  historial: "historial",
  meta: "app_meta",
};
// Tablas "hijas" que en la app usan processId (camelCase) pero en la
// base de datos la columna se llama process_id (snake_case)
const CHILD_STORES = new Set(["actuaciones","documentos","personas","notas_items","tareas","historial"]);

// Columnas de tipo "date": Postgres rechaza el texto vacío, así que "sin fecha" se envía como null.
const DATE_COLS = {
  processes: ["fechaApertura","fechaVencimiento","fechaInforme","fechaIndagacion","fechaInvestigacion","fechaPliego","fechaArchivo"],
  actuaciones: ["fecha"],
};
function toRow(store, obj){
  const row = { ...obj };
  (DATE_COLS[store]||[]).forEach(c=>{ if(row[c]==="") row[c] = null; });
  delete row.id; // "id" es generated always as identity: nunca se envía en insert/update, se referencia aparte con .eq("id", ...)
  if(CHILD_STORES.has(store) && "processId" in row){
    row.process_id = row.processId;
    delete row.processId;
  }
  if(store==="processes"){
    delete row._waSent; // las marcas de "alerta ya enviada" las escribe solo el servidor (daily-alerts)
  }
  if(store==="actuaciones"){
    delete row.alerts_sent; // marcas de "evento ya avisado": solo las escribe el servidor
  }
  return row;
}
function fromRow(store, row){
  if(!row) return row;
  const obj = { ...row };
  if(CHILD_STORES.has(store) && "process_id" in obj){
    obj.processId = obj.process_id;
    delete obj.process_id;
  }
  if(store==="processes" && "wa_sent" in obj){
    obj._waSent = obj.wa_sent || {};
    delete obj.wa_sent;
  }
  return obj;
}

const DB = {
  async add(store, obj){
    const table = STORE_TABLE[store];
    if(store==="meta"){
      const { data, error } = await sbClient.from(table).upsert({key:obj.key, value:obj.value}).select().single();
      if(error) throw error;
      return data;
    }
    const { data, error } = await sbClient.from(table).insert(toRow(store,obj)).select().single();
    if(error) throw error;
    return fromRow(store,data).id;
  },
  async put(store, obj){
    const table = STORE_TABLE[store];
    if(store==="meta"){
      const { error } = await sbClient.from(table).upsert({key:obj.key, value:obj.value});
      if(error) throw error;
      return obj;
    }
    const { error } = await sbClient.from(table).update(toRow(store,obj)).eq("id", obj.id);
    if(error) throw error;
    return obj;
  },
  // Actualiza solo los campos indicados, para no pisar cambios que otro usuario hizo mientras tanto.
  async patch(store, id, fields){
    const { data, error } = await sbClient.from(STORE_TABLE[store]).update(toRow(store,fields)).eq("id", id).select("id");
    if(error) throw error;
    if(!data || !data.length) throw new Error("El registro ya no existe o no tienes permiso para modificarlo.");
  },
  async get(store, key){
    const table = STORE_TABLE[store];
    if(store==="meta"){
      const { data, error } = await sbClient.from(table).select("*").eq("key", key).maybeSingle();
      if(error) throw error;
      return data ? {key:data.key, value:data.value} : undefined;
    }
    const { data, error } = await sbClient.from(table).select("*").eq("id", key).maybeSingle();
    if(error) throw error;
    return fromRow(store, data);
  },
  async del(store, key){
    const table = STORE_TABLE[store];
    const col = store==="meta" ? "key" : "id";
    const { error } = await sbClient.from(table).delete().eq(col, key);
    if(error) throw error;
  },
  async all(store){
    const table = STORE_TABLE[store];
    // Supabase entrega máximo 1000 filas por consulta: se piden por páginas.
    const PAGE = 1000, rows = [];
    for(let from=0; ; from+=PAGE){
      const { data, error } = await sbClient.from(table).select("*").order(store==="meta"?"key":"id",{ascending:true}).range(from, from+PAGE-1);
      if(error) throw error;
      rows.push(...(data||[]));
      if(!data || data.length<PAGE) break;
    }
    if(store==="meta") return rows.map(r=>({key:r.key, value:r.value}));
    return rows.map(r=>fromRow(store,r));
  },
  async byIndex(store, idx, val){
    const table = STORE_TABLE[store];
    const col = idx==="processId" ? "process_id" : idx;
    const { data, error } = await sbClient.from(table).select("*").eq(col, val);
    if(error) throw error;
    return (data||[]).map(r=>fromRow(store,r));
  },
  async clear(store){
    const table = STORE_TABLE[store];
    const col = store==="meta" ? "key" : "id";
    const { error } = await sbClient.from(table).delete().neq(col, "___imposible___");
    if(error) throw error;
  },
};

// Crea un proceso. No se puede pedir la fila de vuelta en el mismo insert: un usuario normal
// solo puede leerla después de que la base de datos se la asigna (trigger asignar_creador).
async function createProcess(obj){
  const { error } = await sbClient.from("processes").insert(toRow("processes", obj));
  if(error) throw error;
  const { data, error: selErr } = await sbClient.from("processes").select("id")
    .eq("created_by", STATE.me.id).eq("radicado", obj.radicado).order("id",{ascending:false}).limit(1);
  if(selErr) throw selErr;
  if(!data || !data.length) throw new Error("El proceso se guardó, pero no quedó asignado a ti. No lo crees de nuevo: pide a un administrador que te lo asigne.");
  return data[0].id;
}

// Cualquier error de guardado o carga que no se haya atendido se muestra, en vez de fallar en silencio.
window.addEventListener("unhandledrejection",(e)=>{
  console.error(e.reason);
  toast("No se pudo completar la acción: "+((e.reason && e.reason.message) || e.reason || "error desconocido"),"err");
});

/* ---- Autenticación ---- */
const loginOverlay = document.getElementById("login-overlay");
function showLogin(){ loginOverlay.classList.add("open"); }
function hideLogin(){ loginOverlay.classList.remove("open"); }

async function doLogin(){
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const errBox = document.getElementById("login-error");
  errBox.classList.add("hidden");
  if(!email || !password){ errBox.textContent = "Ingresa tu correo y tu contraseña."; errBox.classList.remove("hidden"); return; }
  const { error } = await sbClient.auth.signInWithPassword({ email, password });
  if(error){ errBox.textContent = "No pudimos iniciar sesión: " + (/invalid login credentials/i.test(error.message) ? "el correo o la contraseña no son correctos." : error.message); errBox.classList.remove("hidden"); return; }
  hideLogin();
  await onAuthReady();
}
document.getElementById("btn-login").addEventListener("click", doLogin);
document.getElementById("login-password").addEventListener("keydown",(e)=>{ if(e.key==="Enter") doLogin(); });
document.getElementById("btn-forgot-password").addEventListener("click", async ()=>{
  const email = document.getElementById("login-email").value.trim();
  if(!email){ toast("Escribe tu correo arriba primero","err"); return; }
  const { error } = await sbClient.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname.replace(/index\.html$/, "") });
  if(error){ toast("No se pudo enviar el correo: "+error.message,"err"); return; }
  toast("Te enviamos un correo para restablecer tu contraseña","ok");
});
/* ============================================================
   CAMBIO DE CONTRASEÑA
   - Normal: el usuario con sesión escribe su contraseña actual + la nueva.
   - Recuperación: llegó desde el enlace del correo; solo define la nueva.
   ============================================================ */
function translateAuthError(msg){
  const m = String(msg||"");
  if(/different from the old/i.test(m)) return "La nueva contraseña debe ser diferente a la actual.";
  if(/at least \d+ characters/i.test(m)) return "La contraseña es demasiado corta para las reglas del sistema. Usa una más larga.";
  if(/weak|easy to guess|pwned|compromised/i.test(m)) return "Esa contraseña es muy común o apareció en filtraciones. Elige otra más segura.";
  if(/reauthentication|recently logged in/i.test(m)) return "Por seguridad, cierra sesión, vuelve a entrar y repite el cambio.";
  if(/session missing|not authenticated|jwt/i.test(m)) return "Tu sesión venció. Vuelve a iniciar sesión.";
  if(/rate limit|too many/i.test(m)) return "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.";
  return "No se pudo cambiar la contraseña: " + m;
}

function openPasswordDialog(opts = {}){
  const recovery = !!opts.recovery;
  const overlay = smallModal(recovery ? "Crea tu nueva contraseña" : "Cambiar contraseña", `
    <p style="font-size:12.5px;color:var(--text-muted);line-height:1.6;margin-top:0;">
      ${recovery ? "Elige la contraseña con la que vas a entrar de ahora en adelante." : "Por seguridad, escribe tu contraseña actual para confirmar que eres tú."}
    </p>
    ${recovery ? "" : `<div class="field"><label class="field-label">Contraseña actual</label><input type="password" id="pw-current" autocomplete="current-password"></div>`}
    <div class="field"><label class="field-label">Nueva contraseña</label><input type="password" id="pw-new" autocomplete="new-password" placeholder="Mínimo 8 caracteres"></div>
    <div class="field"><label class="field-label">Repite la nueva contraseña</label><input type="password" id="pw-new2" autocomplete="new-password"></div>
    <div class="field" style="display:flex;align-items:center;gap:8px;">
      <input type="checkbox" id="pw-show" style="width:auto;"><label for="pw-show" style="font-size:12.5px;">Mostrar contraseñas</label>
    </div>
    <div id="pw-error" class="login-error hidden"></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;">
      ${recovery ? "" : `<button class="btn" id="pw-cancel">Cancelar</button>`}
      <button class="btn primary" id="pw-save">${recovery ? "Guardar y continuar" : "Cambiar contraseña"}</button>
    </div>`, { locked: recovery });

  const $ = (id)=> overlay.querySelector("#"+id);
  const box = $("pw-error"), saveBtn = $("pw-save");
  const fail = (msg)=>{ box.textContent = msg; box.classList.remove("hidden"); };
  if($("pw-cancel")) $("pw-cancel").addEventListener("click", ()=>overlay.remove());
  $("pw-show").addEventListener("change", (e)=>{
    overlay.querySelectorAll('input[id^="pw-"]:not([type=checkbox])').forEach(i=> i.type = e.target.checked ? "text" : "password");
  });

  saveBtn.addEventListener("click", async ()=>{
    box.classList.add("hidden");
    const current = $("pw-current") ? $("pw-current").value : "";
    const pw = $("pw-new").value, pw2 = $("pw-new2").value;
    if(!recovery && !current) return fail("Escribe tu contraseña actual.");
    if(pw.length < 8) return fail("La nueva contraseña debe tener al menos 8 caracteres.");
    if(pw !== pw2) return fail("Las contraseñas nuevas no coinciden.");
    if(!recovery && pw === current) return fail("La nueva contraseña debe ser diferente a la actual.");
    saveBtn.disabled = true;
    try{
      if(!recovery){
        // se confirma la contraseña actual volviendo a iniciar sesión con ella
        let email = STATE.me && STATE.me.email;
        if(!email){ const { data:{ user } } = await sbClient.auth.getUser(); email = user && user.email; }
        const { error: reErr } = await sbClient.auth.signInWithPassword({ email, password: current });
        if(reErr) return fail("La contraseña actual no es correcta.");
      }
      const { error } = await sbClient.auth.updateUser({ password: pw });
      if(error) return fail(translateAuthError(error.message));
      toast("Contraseña actualizada","ok");
      if(recovery){ RECOVERY_MODE = false; history.replaceState(null, "", location.pathname + location.search.replace(/[?&]type=recovery/,"")); }
      overlay.remove();
    }catch(err){
      fail(translateAuthError(err && err.message ? err.message : err));
    }finally{
      saveBtn.disabled = false;
    }
  });
  setTimeout(()=>{ const f = $("pw-current") || $("pw-new"); if(f) f.focus(); }, 0);
}
document.getElementById("btn-password").addEventListener("click", ()=> openPasswordDialog());

async function doLogout(){
  await sbClient.auth.signOut();
  location.reload();
}
document.getElementById("btn-logout").addEventListener("click", doLogout);

let REALTIME_WIRED = false;
function wireRealtimeSync(){
  if(REALTIME_WIRED) return;
  REALTIME_WIRED = true;
  let debounceTimer = null;
  const debouncedRefresh = ()=>{ clearTimeout(debounceTimer); debounceTimer = setTimeout(()=>refreshAll(), 600); };
  const tables = ["processes","actuaciones","documentos","personas","notas_items","tareas","historial","process_assignments"];
  const channel = sbClient.channel("ocid-realtime");
  tables.forEach(t=> channel.on("postgres_changes", {event:"*", schema:"public", table:t}, debouncedRefresh));
  channel.subscribe();
}

async function loadMyProfile(){
  const { data: { user } } = await sbClient.auth.getUser();
  if(!user){ STATE.me = null; return; }
  let { data: profile } = await sbClient.from("profiles").select("id,email,role").eq("id", user.id).maybeSingle();
  if(!profile){
    // Por si el trigger aún no creó el perfil (usuarios creados antes de correr schema_update_2.sql)
    try{
      const { data: created } = await sbClient.from("profiles").insert({id:user.id, email:user.email, role:"user"}).select().maybeSingle();
      profile = created || { id:user.id, email:user.email, role:"user" };
    }catch(err){
      profile = { id:user.id, email:user.email, role:"user" };
    }
  }
  STATE.me = profile;
  const roleBadge = document.getElementById("sb-user-role");
  if(roleBadge) roleBadge.textContent = profile.role==="admin" ? "Administrador" : "Usuario";
  const waBtn = document.getElementById("btn-whatsapp-config");
  if(waBtn) waBtn.classList.toggle("hidden", profile.role!=="admin");
  const tgBtn = document.getElementById("btn-telegram-config");
  if(tgBtn) tgBtn.classList.toggle("hidden", profile.role!=="admin");
}

async function onAuthReady(){
  const { data: { session } } = await sbClient.auth.getSession();
  if(!session){ showLogin(); return; }
  document.getElementById("sb-user-email").textContent = session.user.email;
  await loadMyProfile();
  initDashScope();
  wireRealtimeSync();
  syncPushSubscription();
  await refreshAll();
}


/* ============================================================
   2. FESTIVOS COLOMBIANOS + CÁLCULO DE DÍAS HÁBILES
   ============================================================ */
function easterDate(year){ // algoritmo de Meeus/Jones/Butcher
  const a=year%19,b=Math.floor(year/100),c=year%100,d=Math.floor(b/4),e=b%4,
    f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,
    i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451),
    month=Math.floor((h+l-7*m+114)/31), day=((h+l-7*m+114)%31)+1;
  return new Date(year,month-1,day);
}
function addDays(d,n){ const r=new Date(d); r.setDate(r.getDate()+n); return r; }
function nextMonday(d){ const wd=d.getDay(); if(wd===1) return new Date(d); const add=(8-wd)%7 || 7; return addDays(d, wd===0?1:add); }
function ymd(d){ return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }

function colombianHolidays(year){
  const list = [];
  const push=(d)=>list.push(ymd(d));
  push(new Date(year,0,1)); push(new Date(year,4,1)); push(new Date(year,6,20));
  push(new Date(year,7,7)); push(new Date(year,11,8)); push(new Date(year,11,25));
  const moved = [[0,6],[2,19],[5,29],[7,15],[9,12],[10,1],[10,11]];
  moved.forEach(([m,day])=> push(nextMonday(new Date(year,m,day))));
  const easter = easterDate(year);
  push(addDays(easter,-3)); push(addDays(easter,-2));
  push(nextMonday(addDays(easter,39)));
  push(nextMonday(addDays(easter,60)));
  push(nextMonday(addDays(easter,68)));
  return new Set(list);
}
let holidaysCache = {};
function getHolidaySet(year){
  if(!holidaysCache[year]) holidaysCache[year] = colombianHolidays(year);
  return holidaysCache[year];
}
function isBusinessDay(d, extraHolidays){
  const wd=d.getDay(); if(wd===0||wd===6) return false;
  const set = getHolidaySet(d.getFullYear());
  const key = ymd(d);
  if(set.has(key)) return false;
  if(extraHolidays && extraHolidays.has(key)) return false;
  return true;
}
function addBusinessDays(startDate, n, extraHolidays){
  let d = new Date(startDate), count=0;
  if(n<=0) return d;
  while(count<n){ d = addDays(d,1); if(isBusinessDay(d, extraHolidays)) count++; }
  return d;
}
function businessDaysBetween(from,to){
  if(to<from) return -businessDaysBetween(to,from);
  let d=new Date(from), n=0;
  while(ymd(d)!==ymd(to)){ d=addDays(d,1); if(isBusinessDay(d)) n++; }
  return n;
}

/* ============================================================
   3. ESTADO GLOBAL Y CONSTANTES
   ============================================================ */
const ESTADOS = ["Indagación previa","Investigación disciplinaria","Pliego de cargos","Inhibitorio","Acumulado","Archivado"];
const FOLDERS = ["Expediente Completo","Anexos"];
// Línea de tiempo procesal: cada etapa guarda su propia fecha y NUNCA se borra al avanzar,
// de modo que quedan todas: informe → indagación → investigación → pliego de cargos / archivo.
// fechaArchivo es además la fecha de cierre real (la usan las estadísticas de tiempo).
const FECHAS_FLUJO = [
  {key:"fechaInforme",       label:"Fecha de informe"},
  {key:"fechaIndagacion",    label:"Fecha de indagación"},
  {key:"fechaInvestigacion", label:"Fecha de investigación"},
  {key:"fechaPliego",        label:"Fecha de pliego de cargos"},
  {key:"fechaArchivo",       label:"Fecha de archivo"},
];
const ESTADO_A_FECHA = {
  "Indagación previa":"fechaIndagacion",
  "Investigación disciplinaria":"fechaInvestigacion",
  "Pliego de cargos":"fechaPliego",
  "Archivado":"fechaArchivo",
};
const TERM_PLANTILLAS = [
  {nombre:"Pruebas", dias:10},{nombre:"Notificación personal", dias:5},{nombre:"Edicto", dias:3}
];

let STATE = {
  view:"dashboard",
  processes:[],
  filters:{ estado:new Set(), anio:new Set(), prioridad:new Set(), quick:null },
  search:"",
  sort:{col:"radicado", dir:1},
  visibleCols:{radicado:1,investigado:1,estado:1,prioridad:1,fechaApertura:1,fechaVencimiento:1},
  calDate:new Date(),
  currentProcessId:null,
  currentTab:"resumen",
  resumenEditMode:false,
  dashScope:"admin",          // "admin" (todos los procesos) | "personal" (solo los asignados a mí)
  myAssignedIds:new Set(),    // ids de procesos asignados al usuario logueado
  me:null, // {id, email, role} del usuario logueado, se llena en loadMyProfile()
};

function toast(msg, kind){
  const el=document.createElement("div"); el.className="toast"+(kind?(" "+kind):"");
  el.textContent=msg; document.getElementById("toast-wrap").appendChild(el);
  setTimeout(()=>el.remove(),3400);
}
function esc(s){ return (s==null?"":String(s)).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function fmtDate(s){ if(!s) return "—"; const d=new Date(s+"T00:00:00"); if(isNaN(d)) return s; return d.toLocaleDateString("es-CO",{day:"2-digit",month:"short",year:"numeric"}); }
function todayStr(){ return ymd(new Date()); }

async function logHistorial(processId, cambio){
  // Quién hizo el cambio: correo de la sesión (importante para trazabilidad disciplinaria).
  let usuario = STATE.me && STATE.me.email;
  if(!usuario){
    try{ const { data:{ user } } = await sbClient.auth.getUser(); usuario = user && user.email; }catch(e){}
  }
  await DB.add("historial",{processId, fecha:new Date().toISOString(), cambio, usuario: usuario || "Usuario desconocido"});
}

/* ============================================================
   4. CARGA Y REFRESCO
   ============================================================ */
async function loadMyAssignments(){
  STATE.myAssignedIds = new Set();
  if(!STATE.me || !STATE.me.id) return;
  const { data, error } = await sbClient.from("process_assignments").select("process_id").eq("user_id", STATE.me.id);
  if(!error && data) data.forEach(a=> STATE.myAssignedIds.add(a.process_id));
}
async function reloadProcesses(){
  STATE.processes = await DB.all("processes");
  await loadMyAssignments();
  renderSidebarCounts();
}

// Procesos que muestra el Dashboard según el alcance elegido.
// Un usuario normal ya solo recibe sus procesos asignados (por RLS), así que
// el filtro "personal" solo cambia algo para el administrador.
function scopedProcesses(){
  const isAdmin = STATE.me && STATE.me.role === "admin";
  if(isAdmin && STATE.dashScope === "personal") return STATE.processes.filter(p=> STATE.myAssignedIds.has(p.id));
  return STATE.processes;
}
function updateScopeToggleUI(){
  const isAdmin = STATE.me && STATE.me.role === "admin";
  const wrap = document.getElementById("dash-scope-toggle");
  if(!wrap) return;
  wrap.classList.toggle("hidden", !isAdmin);
  wrap.querySelectorAll("button").forEach(b=> b.classList.toggle("active", b.dataset.scope === STATE.dashScope));
  const cap = document.getElementById("dash-scope-caption");
  if(cap){
    if(!isAdmin) cap.textContent = "Tus procesos asignados";
    else cap.textContent = STATE.dashScope === "personal" ? "Solo los procesos asignados a ti" : "Todos los procesos del sistema";
  }
}
function initDashScope(){
  const isAdmin = STATE.me && STATE.me.role === "admin";
  let saved = null;
  try{ saved = localStorage.getItem("ocid_dash_scope"); }catch(e){}
  STATE.dashScope = (isAdmin && saved === "personal") ? "personal" : "admin";
  updateScopeToggleUI();
}
document.querySelectorAll("#dash-scope-toggle button").forEach(b=> b.addEventListener("click", ()=>{
  STATE.dashScope = b.dataset.scope;
  try{ localStorage.setItem("ocid_dash_scope", STATE.dashScope); }catch(e){}
  updateScopeToggleUI();
  renderDashboard();
}));
async function refreshAll(){
  await reloadProcesses();
  renderCurrentView();
  updateGlobalTasksBadge();
}

/* ============================================================
   5. NAVEGACIÓN / SIDEBAR
   ============================================================ */
function isMobileViewport(){ return window.innerWidth <= 900; }
function openSidebar(){
  document.getElementById("sidebar").classList.remove("collapsed");
  if(isMobileViewport()) document.getElementById("sidebar-backdrop").classList.add("show");
}
function closeSidebar(){
  document.getElementById("sidebar").classList.add("collapsed");
  document.getElementById("sidebar-backdrop").classList.remove("show");
}
function toggleSidebar(){
  const collapsed = document.getElementById("sidebar").classList.contains("collapsed");
  if(collapsed) openSidebar(); else closeSidebar();
}
// En móvil el panel arranca cerrado para dejar toda la pantalla al contenido.
if(isMobileViewport()) document.getElementById("sidebar").classList.add("collapsed");
document.getElementById("sidebar-backdrop").addEventListener("click", closeSidebar);

document.querySelectorAll(".sb-item[data-view]").forEach(el=>{
  el.addEventListener("click",()=>{
    document.querySelectorAll(".sb-item[data-view]").forEach(x=>x.classList.remove("active"));
    el.classList.add("active");
    document.querySelectorAll(".sb-item[data-view]").forEach(x=> x===el ? x.setAttribute("aria-current","page") : x.removeAttribute("aria-current"));
    STATE.view = el.dataset.view;
    document.getElementById("view-sub").textContent = "";
    document.querySelectorAll(".view").forEach(v=>v.classList.remove("active"));
    document.getElementById("view-"+STATE.view).classList.add("active");
    const titles={dashboard:"Dashboard",kanban:"Vista Kanban",table:"Vista Tabla",calendar:"Calendario",stats:"Estadísticas"};
    document.getElementById("view-title").textContent = titles[STATE.view];
    renderCurrentView();
    if(isMobileViewport()) closeSidebar();
  });
});
document.querySelectorAll(".sb-item[data-filter-state]").forEach(el=>{
  el.addEventListener("click",()=>{
    STATE.filters.quick = el.dataset.filterState;
    STATE.filters.mine = false;
    document.querySelector('.sb-item[data-view="table"]').click();
  });
});
// Las tarjetas del tablero abren la tabla ya filtrada (respetando la vista Administrador / Personal).
document.querySelectorAll("[data-kpi]").forEach(el=> el.addEventListener("click",()=> openTableWith(el.dataset.kpi)));
function openTableWith(quick){
  STATE.filters = {estado:new Set(),anio:new Set(),prioridad:new Set(),quick, mine:STATE.dashScope==="personal"};
  STATE.search = "";
  document.querySelector('.sb-item[data-view="table"]').click();
}
document.getElementById("btn-toggle-sidebar").addEventListener("click", toggleSidebar);
document.getElementById("theme-toggle").addEventListener("click",async ()=>{
  const html=document.documentElement;
  const next = html.getAttribute("data-theme")==="dark"?"light":"dark";
  html.setAttribute("data-theme", next);
  document.getElementById("theme-toggle").querySelector(".dot").textContent = next==="dark"?"☀":"☾";
  document.getElementById("theme-toggle").setAttribute("aria-checked", String(next==="dark"));
  // El tema es una preferencia de cada navegador: ya no se guarda en la base compartida.
  try{ localStorage.setItem("ocid-theme", next); }catch(e){}
});

function renderCurrentView(){
  if(STATE.view==="dashboard") renderDashboard();
  else if(STATE.view==="kanban") renderKanban();
  else if(STATE.view==="table") renderTable();
  else if(STATE.view==="calendar") renderCalendar();
  else if(STATE.view==="stats") renderStats();
}

function renderSidebarCounts(){
  const total = STATE.processes.length;
  const archived = STATE.processes.filter(p=>p.estado==="Archivado").length;
  const active = total-archived;
  const overdue = STATE.processes.filter(p=>getOverdueTerms(p).length>0).length;
  document.getElementById("cnt-active").textContent = active;
  document.getElementById("cnt-overdue").textContent = overdue;
  document.getElementById("cnt-archived").textContent = archived;
}

/* ============================================================
   6. TÉRMINOS: helpers sobre un proceso
   ============================================================ */
function getAllTerms(p){
  // Combina los términos manuales (pestaña Términos) con la fecha de vencimiento
  // general del proceso, para que ambas disparen alertas, calendario y colores.
  const arr = [...(p.terminos||[])];
  if(p.fechaVencimiento){
    arr.push({ nombre:"Vencimiento del proceso", fechaVence:p.fechaVencimiento, cumplido: p.estado==="Archivado" });
  }
  return arr;
}
function getOverdueTerms(p){
  if(p.estado==="Archivado") return [];
  return getAllTerms(p).filter(t=>!t.cumplido && t.fechaVence && t.fechaVence < todayStr());
}
// Días HÁBILES (sin fines de semana ni festivos colombianos) que faltan hasta una fecha "YYYY-MM-DD".
// Es el mismo cálculo de la pestaña Términos, para que "vence en 3 días" signifique lo mismo en todas partes.
function diasHabilesHasta(fechaStr){
  return businessDaysBetween(new Date(todayStr()+"T00:00:00"), new Date(fechaStr+"T00:00:00"));
}
// Texto y tono de un plazo: "Vencido hace 2 días hábiles", "Vence hoy", "Falta 1 día hábil"...
function plazoInfo(fecha){
  const n = Math.abs(diasHabilesHasta(fecha)), dias = n===1 ? "1 día hábil" : `${n} días hábiles`;
  if(fecha < todayStr()) return { kind:"red", txt: n ? `Vencido hace ${dias}` : "Vencido" };
  if(fecha === todayStr()) return { kind:"red", txt:"Vence hoy" };
  if(!n) return { kind:"yellow", txt:"Vence en día no hábil" };
  return { kind: n<=7 ? "yellow" : "", txt: `${n===1?"Falta":"Faltan"} ${dias}` };
}
function plazoChip(fecha){ const i = plazoInfo(fecha); return `<span class="badge due-${i.kind||"none"}">${i.txt}</span>`; }
function getUpcomingTerms(p, days){
  if(p.estado==="Archivado") return [];
  return getAllTerms(p).filter(t=>{
    if(t.cumplido || !t.fechaVence || t.fechaVence < todayStr()) return false;
    return diasHabilesHasta(t.fechaVence) <= days;
  });
}

/* ============================================================
   7. DASHBOARD
   ============================================================ */
function renderDashboard(){
  const ps = scopedProcesses();
  const scopeIds = new Set(ps.map(p=>p.id));
  const archived = ps.filter(p=>p.estado==="Archivado");
  const activos = ps.filter(p=>p.estado!=="Archivado");
  const investigacion = ps.filter(p=>p.estado==="Investigación disciplinaria");
  const indagacion = ps.filter(p=>p.estado==="Indagación previa");
  const vencen7 = ps.filter(p=>getUpcomingTerms(p,7).length>0);
  const nVencidos = ps.filter(p=>getOverdueTerms(p).length>0).length;
  document.getElementById("kpi-vencidos").textContent = nVencidos;
  document.querySelector('[data-kpi="__vencidos__"]').classList.toggle("bad", nVencidos>0);
  document.querySelector('[data-kpi="__vencen7__"]').classList.toggle("warn", vencen7.length>0);
  document.getElementById("kpi-activos").textContent = activos.length;
  document.getElementById("kpi-investigacion").textContent = investigacion.length;
  document.getElementById("kpi-indagacion").textContent = indagacion.length;
  document.getElementById("kpi-archivados").textContent = archived.length;
  document.getElementById("kpi-vencen").textContent = vencen7.length;

  // alertas
  let alertItems = [];
  ps.forEach(p=>{
    getOverdueTerms(p).forEach(t=> alertItems.push({p,t}));
    getUpcomingTerms(p,7).forEach(t=> alertItems.push({p,t}));
  });
  alertItems.sort((a,b)=> a.t.fechaVence.localeCompare(b.t.fechaVence));
  document.getElementById("alert-cnt").textContent = alertItems.length;
  const alertsEl = document.getElementById("alerts-list");
  alertsEl.innerHTML = alertItems.length? alertItems.slice(0,10).map(a=>`
    <div class="alert-row due" data-open="${a.p.id}">
      <div class="txt">
        <div class="radicado">${esc(a.p.radicado||"(sin radicado)")} — ${esc(a.t.nombre)}</div>
        <div class="meta">${esc(a.p.investigado||"")} · ${fmtDate(a.t.fechaVence)}</div>
      </div>
      ${plazoChip(a.t.fechaVence)}
    </div>`).join("") + (alertItems.length>10?`<div class="empty-hint">Se muestran las 10 más urgentes de ${alertItems.length}. Usa las tarjetas de arriba para ver todas.</div>`:"") : `<div class="empty-hint">No hay alertas de términos por ahora.</div>`;
  alertsEl.querySelectorAll("[data-open]").forEach(el=> el.addEventListener("click",()=>openProcessModal(Number(el.dataset.open))));

  // distribución de procesos (pizza: archivados, investigación, indagación)
  renderDistribucionPie(archived.length, investigacion.length, indagacion.length, ps.length, ps.filter(p=>p.estado==="Pliego de cargos").length);

  // actividad reciente (compacta)
  sbClient.from("historial").select("*").order("fecha",{ascending:false}).limit(300).then(({data, error})=>{
    if(error) throw error;
    const all = (data||[]).map(h=>fromRow("historial",h)).filter(h=> scopeIds.has(h.processId));
    const el = document.getElementById("recent-activity");
    const top = all.slice(0,5);
    el.innerHTML = top.length? top.map(h=>{
      const p = ps.find(x=>x.id===h.processId);
      return `<div class="alert-row" data-open="${h.processId}"><div class="txt"><div class="radicado">${esc(p?p.radicado:"Proceso")}</div><div class="meta">${esc(h.cambio)} · ${new Date(h.fecha).toLocaleString("es-CO")}</div></div></div>`;
    }).join("") : `<div class="empty-hint">Aún no hay actividad registrada.</div>`;
    el.querySelectorAll("[data-open]").forEach(x=>x.addEventListener("click",()=>openProcessModal(Number(x.dataset.open))));
  });

  // mini calendario del mes actual con puntos
  renderMiniCalendar();

  // recientes
  const rec = [...ps].sort((a,b)=>(b.actualizadoEn||"").localeCompare(a.actualizadoEn||"")).slice(0,6);
  const recEl = document.getElementById("recent-processes");
  recEl.innerHTML = rec.length? rec.map(p=>`
    <div class="alert-row" data-open="${p.id}">
      <div class="txt"><div class="radicado">${esc(p.radicado||"(sin radicado)")}</div><div class="meta">${esc(p.investigado||"")}</div></div>
      ${estadoBadge(p)}
    </div>`).join("") : `<div class="empty-hint">Crea tu primer proceso para verlo aquí.</div>`;
  recEl.querySelectorAll("[data-open]").forEach(el=> el.addEventListener("click",()=>openProcessModal(Number(el.dataset.open))));
}

function renderDistribucionPie(nArchivados, nInvestigacion, nIndagacion, total, nPliego){
  nPliego = nPliego || 0;
  const el = document.getElementById("pie-distribucion");
  if(!total){ el.innerHTML = `<div class="empty-hint">Crea procesos para ver la distribución.</div>`; return; }
  const otros = Math.max(0, total - nArchivados - nInvestigacion - nIndagacion - nPliego);
  const segments = [
    {label:"Archivados", value:nArchivados, color:"var(--text-muted)"},
    {label:"Investigación", value:nInvestigacion, color:"var(--accent)"},
    {label:"Indagación", value:nIndagacion, color:"var(--info)"},
    {label:"Pliego de cargos", value:nPliego, color:"var(--brand-purple)"},
  ];
  if(otros>0) segments.push({label:"Otros estados", value:otros, color:"var(--border)"});
  const R=78, CX=86, CY=86;
  let acc = 0;
  const resolvedColors = segments.map(s=>{
    const tmp = document.createElement("div"); tmp.style.color = s.color; document.body.appendChild(tmp);
    const c = getComputedStyle(tmp).color; tmp.remove(); return c;
  });
  let paths = "";
  segments.forEach((s,i)=>{
    if(s.value<=0) return;
    const frac = s.value/total;
    const startAngle = acc*2*Math.PI - Math.PI/2;
    acc += frac;
    const endAngle = acc*2*Math.PI - Math.PI/2;
    const x1 = CX + R*Math.cos(startAngle), y1 = CY + R*Math.sin(startAngle);
    const x2 = CX + R*Math.cos(endAngle), y2 = CY + R*Math.sin(endAngle);
    const large = frac>0.5 ? 1 : 0;
    if(frac>=0.9999){
      paths += `<circle cx="${CX}" cy="${CY}" r="${R}" fill="${resolvedColors[i]}"></circle>`;
    } else {
      paths += `<path d="M${CX},${CY} L${x1.toFixed(2)},${y1.toFixed(2)} A${R},${R} 0 ${large} 1 ${x2.toFixed(2)},${y2.toFixed(2)} Z" fill="${resolvedColors[i]}"></path>`;
    }
  });
  const svg = `<svg viewBox="0 0 172 172" width="172" height="172" aria-hidden="true">${paths}<circle cx="${CX}" cy="${CY}" r="50" fill="var(--surface)"></circle><text x="${CX}" y="${CY+4}" text-anchor="middle" class="pie-n">${total}</text><text x="${CX}" y="${CY+20}" text-anchor="middle" class="pie-l">procesos</text></svg>`;
  const legend = segments.filter(s=>s.value>0).map(s=>`
    <div class="li"><span class="sw" style="background:${s.color};"></span><span class="lbl2">${esc(s.label)}</span><span class="num">${s.value}</span></div>`).join("");
  el.innerHTML = `<div class="pie-wrap"><div>${svg}</div><div class="pie-legend">${legend}</div></div>`;
}

async function renderMiniCalendar(){
  const scoped = scopedProcesses();
  const scopeIds = new Set(scoped.map(p=>p.id));
  const acts = (await DB.all("actuaciones")).filter(a=> scopeIds.has(a.processId));
  const now = new Date(); const y=now.getFullYear(), m=now.getMonth();
  const first = new Date(y,m,1); const startWd = first.getDay();
  const daysInMonth = new Date(y,m+1,0).getDate();
  let html = `<div class="cal-grid mini">`;
  ["D","L","M","X","J","V","S"].forEach(d=> html+=`<div class="cal-dow">${d}</div>`);
  for(let i=0;i<startWd;i++) html+=`<div class="cal-cell other"></div>`;
  const termsByDay = {};
  scoped.forEach(p=> getAllTerms(p).forEach(t=>{ if(!t.cumplido && t.fechaVence){ (termsByDay[t.fechaVence]=termsByDay[t.fechaVence]||[]).push(t); } }));
  const actsByDay = {};
  acts.forEach(a=>{ (actsByDay[a.fecha]=actsByDay[a.fecha]||[]).push(a); });
  for(let d=1; d<=daysInMonth; d++){
    const key = ymd(new Date(y,m,d));
    const isToday = key===todayStr();
    let dots="";
    if(termsByDay[key]) dots += `<div style="display:flex;gap:2px;justify-content:center;margin-top:3px;"><span class="dot-ind ${key<=todayStr()?'red':'yellow'}"></span></div>`;
    if(actsByDay[key]) dots += `<div style="display:flex;gap:2px;justify-content:center;margin-top:1px;"><span class="dot-ind green"></span></div>`;
    html += `<div class="cal-cell ${isToday?'today':''}"><div class="dnum">${d}</div>${dots}</div>`;
  }
  for(let i=(startWd+daysInMonth)%7; i>0 && i<7; i++) html+=`<div class="cal-cell other"></div>`;
  html += `</div>`;
  document.getElementById("mini-calendar").innerHTML = html;
}

/* ============================================================
   8. KANBAN
   ============================================================ */
async function renderKanban(){
  const tb = document.getElementById("kanban-toolbar");
  const board = document.getElementById("kanban-board");
  const isAdmin = STATE.me && STATE.me.role === "admin";

  if(!isAdmin){
    tb.innerHTML = "";
    board.innerHTML = `<div class="empty-hint">El tablero de asignación es solo para administradores. Aquí ves los procesos que te asignaron en la vista Tabla o Dashboard.</div>`;
    return;
  }

  tb.innerHTML = `<div style="font-size:12.5px;color:var(--text-muted);">Arrastra una tarjeta a un usuario para asignarle ese proceso (reemplaza cualquier asignación anterior de esa tarjeta). Suéltala en "Sin asignar" para quitarle todos los responsables.</div>`;
  board.innerHTML = `<div class="empty-hint">Cargando asignaciones...</div>`;

  const [{ data: profiles, error: perr }, { data: asigns, error: aerr }] = await Promise.all([
    sbClient.from("profiles").select("id,email,role").order("email"),
    sbClient.from("process_assignments").select("process_id,user_id"),
  ]);
  if(perr || aerr){ board.innerHTML = `<div class="empty-hint">No se pudo cargar el tablero de asignación.</div>`; return; }

  // processId -> [userId, ...]
  const byProcess = {};
  (asigns||[]).forEach(a=>{ (byProcess[a.process_id]=byProcess[a.process_id]||[]).push(a.user_id); });

  const columns = [{ id:"__unassigned__", label:"Sin asignar" }, ...(profiles||[]).map(p=>({ id:p.id, label:p.email, role:p.role }))];

  board.innerHTML = "";
  columns.forEach(col=>{
    const items = STATE.processes.filter(p=>{
      const assignees = byProcess[p.id] || [];
      if(col.id==="__unassigned__") return assignees.length===0;
      return assignees[0] === col.id; // se muestra en la columna del primer responsable
    });
    const colEl = document.createElement("div");
    colEl.className="kcol"; colEl.dataset.col=col.id;
    colEl.innerHTML = `<div class="kcol-head">${esc(col.label)}${col.role==="admin"?' <span class="badge tag" style="font-size:9px;">admin</span>':""}<span class="n">${items.length}</span></div>`;
    items.forEach(p=>{
      const assignees = byProcess[p.id] || [];
      const c = document.createElement("div");
      c.className="kcard"; c.draggable=true; c.dataset.id=p.id;
      const overdue = getOverdueTerms(p).length;
      c.innerHTML = `
        <div class="kc-top"><span class="rad">${esc(p.radicado||"(sin radicado)")}</span>${prioBadge(p.prioridad)}</div>
        <div class="who">${esc(p.investigado||"Sin investigado")}</div>
        <div class="kc-tags">${estadoBadge(p)}${overdue?`<span class="badge priority-alta">${overdue} vencido${overdue>1?'s':''}</span>`:""}${assignees.length>1?`<span class="badge tag">+${assignees.length-1} más</span>`:""}</div>`;
      c.addEventListener("dragstart",()=>{ c.classList.add("dragging"); });
      c.addEventListener("dragend",()=>{ c.classList.remove("dragging"); });
      c.addEventListener("click",(e)=>{ if(!c.classList.contains("dragging")) openProcessModal(p.id); });
      colEl.appendChild(c);
    });
    colEl.addEventListener("dragover",(e)=>{ e.preventDefault(); colEl.classList.add("dragover"); });
    colEl.addEventListener("dragleave",()=> colEl.classList.remove("dragover"));
    colEl.addEventListener("drop", async (e)=>{
      e.preventDefault(); colEl.classList.remove("dragover");
      const dragging = document.querySelector(".kcard.dragging");
      if(!dragging) return;
      const id = Number(dragging.dataset.id);
      const currentAssignees = byProcess[id] || [];
      if(col.id!=="__unassigned__" && currentAssignees.length===1 && currentAssignees[0]===col.id) return;
      if(col.id==="__unassigned__" && currentAssignees.length===0) return;
      const p = STATE.processes.find(x=>x.id===id);
      try{
        // Primero se asigna y luego se quitan los demás: si algo falla, el proceso no queda sin responsable.
        let del = sbClient.from("process_assignments").delete().eq("process_id", id);
        if(col.id!=="__unassigned__"){
          const { error } = await sbClient.from("process_assignments").upsert({process_id:id, user_id:col.id}, {onConflict:"process_id,user_id", ignoreDuplicates:true});
          if(error) throw error;
          del = del.neq("user_id", col.id);
        }
        const { error: delErr } = await del;
        if(delErr) throw delErr;
        await logHistorial(id, col.id==="__unassigned__" ? "Proceso desasignado (kanban)" : `Proceso asignado a ${col.label} (kanban)`);
        toast("Asignación actualizada","ok");
        await refreshAll();
      }catch(err){
        toast("No se pudo actualizar la asignación: "+(err.message||err),"err");
      }
    });
    board.appendChild(colEl);
  });
}
function prioBadge(pr){
  if(!pr) return "";
  const cls = pr==="Alta"?"priority-alta":pr==="Media"?"priority-media":"priority-baja";
  return `<span class="badge ${cls}"><i class="pdot"></i>${esc(pr)}</span>`;
}
function estadoBadge(p){
  const label = p.motivoArchivo ? `${p.estado} · ${p.motivoArchivo}` : (p.estado||"");
  const cls = {"Indagación previa":"st-ind","Investigación disciplinaria":"st-inv","Pliego de cargos":"st-pliego","Archivado":"st-arch"}[p.estado] || "tag";
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

/* ============================================================
   9. TABLA
   ============================================================ */
const TABLE_COLS = [
  {key:"radicado",lbl:"Radicado"},
  {key:"investigado",lbl:"Investigado"},{key:"estado",lbl:"Estado"},
  {key:"prioridad",lbl:"Prioridad"},
  {key:"fechaApertura",lbl:"Apertura"},{key:"fechaVencimiento",lbl:"Vencimiento"},
];
function filteredProcesses(){
  const f = STATE.filters;
  let arr = [...(f.mine ? scopedProcesses() : STATE.processes)];
  if(f.quick==="__active__") arr = arr.filter(p=>p.estado!=="Archivado");
  else if(f.quick==="__vencidos__") arr = arr.filter(p=>getOverdueTerms(p).length>0);
  else if(f.quick==="__vencen7__") arr = arr.filter(p=>getUpcomingTerms(p,7).length>0);
  else if(f.quick) arr = arr.filter(p=>p.estado===f.quick);
  if(f.estado.size) arr = arr.filter(p=>f.estado.has(p.estado));
  if(f.prioridad.size) arr = arr.filter(p=>f.prioridad.has(p.prioridad));
  if(f.anio.size) arr = arr.filter(p=> p.fechaApertura && f.anio.has(String(new Date(p.fechaApertura+"T00:00:00").getFullYear())));
  if(STATE.search){
    const q = STATE.search.toLowerCase();
    arr = arr.filter(p=> [p.radicado,p.investigado,p.quejoso,p.resumen,p.observaciones].some(v=> (v||"").toLowerCase().includes(q)));
  }
  const {col,dir} = STATE.sort;
  const val = p=> col==="prioridad" ? ({Alta:"1",Media:"2",Baja:"3"}[p.prioridad]||"") : String(p[col]||"");
  arr.sort((a,b)=>{ const x=val(a), y=val(b); if(!x||!y) return x?-1:y?1:0; return x.localeCompare(y)*dir; }); // los vacíos, siempre al final
  return arr;
}
function uniqVals(key){ return [...new Set(STATE.processes.map(p=>p[key]).filter(Boolean))].sort(); }
function uniqYears(){ return [...new Set(STATE.processes.map(p=>p.fechaApertura && new Date(p.fechaApertura+"T00:00:00").getFullYear()).filter(Boolean))].sort((a,b)=>b-a).map(String); }

function makeFilterChip(label, key, options){
  const wrap = document.createElement("div"); wrap.className="chip-select";
  const active = STATE.filters[key].size;
  wrap.innerHTML = `<button>${label}${active?` (${active})`:""} ▾</button><div class="dd">${options.map(o=>`
    <label class="dd-item"><input type="checkbox" value="${esc(o)}" ${STATE.filters[key].has(o)?"checked":""}> ${esc(o)}</label>`).join("")||'<div class="dd-item">Sin opciones</div>'}</div>`;
  wrap.querySelector("button").addEventListener("click",(e)=>{ e.stopPropagation(); document.querySelectorAll(".chip-select .dd").forEach(d=>d!==wrap.querySelector(".dd")&&d.classList.remove("open")); wrap.querySelector(".dd").classList.toggle("open"); });
  wrap.querySelectorAll("input").forEach(inp=> inp.addEventListener("change",()=>{
    if(inp.checked) STATE.filters[key].add(inp.value); else STATE.filters[key].delete(inp.value);
    renderTable();
  }));
  return wrap;
}
document.addEventListener("click",(e)=>{ if(e.target.closest && e.target.closest(".dd")) return; document.querySelectorAll(".chip-select .dd.open").forEach(d=>d.classList.remove("open")); });

function renderTable(){
  const tb = document.getElementById("table-toolbar");
  // La barra se reconstruye en cada cambio: se recuerda el cursor del buscador y el menú abierto.
  const act = document.activeElement;
  const caret = (act && act.id==="table-search") ? [act.selectionStart, act.selectionEnd] : null;
  const openIdx = [...tb.querySelectorAll(".dd")].findIndex(d=>d.classList.contains("open"));
  tb.innerHTML = "";
  const searchWrap = document.createElement("input");
  searchWrap.type="text"; searchWrap.id="table-search"; searchWrap.placeholder="Filtrar en esta vista..."; searchWrap.setAttribute("aria-label","Filtrar en esta vista"); searchWrap.style.maxWidth="220px";
  searchWrap.value = STATE.search;
  searchWrap.addEventListener("input",(e)=>{ STATE.search=e.target.value; renderTable(); });
  tb.appendChild(searchWrap);
  tb.appendChild(makeFilterChip("Estado","estado",ESTADOS));
  tb.appendChild(makeFilterChip("Año","anio",uniqYears()));
  tb.appendChild(makeFilterChip("Prioridad","prioridad",["Alta","Media","Baja"]));
  const f = STATE.filters;
  if(f.quick || f.mine){ // el filtro rápido no se veía en ninguna parte y la tabla parecía incompleta
    const names = {__active__:"Activos",__vencidos__:"Vencidos",__vencen7__:"Vencen en 7 días hábiles"};
    const chip = document.createElement("button"); chip.className="quick-chip"; chip.title="Quitar este filtro";
    chip.textContent = [f.quick && (names[f.quick]||f.quick), f.mine && "Mis procesos"].filter(Boolean).join(" · ")+" ✕";
    chip.addEventListener("click",()=>{ f.quick=null; f.mine=false; renderTable(); });
    tb.appendChild(chip);
  }
  const sortSel = document.createElement("select"); sortSel.className="only-mobile"; sortSel.setAttribute("aria-label","Ordenar por");
  sortSel.innerHTML = TABLE_COLS.map(c=>`<option value="${c.key}" ${STATE.sort.col===c.key?"selected":""}>Ordenar: ${c.lbl}</option>`).join("");
  sortSel.addEventListener("change",()=>{ STATE.sort={col:sortSel.value,dir:1}; renderTable(); });
  tb.appendChild(sortSel);
  const grow = document.createElement("div"); grow.className="flexgrow"; tb.appendChild(grow);
  const colsBtn = document.createElement("div"); colsBtn.className="chip-select cols-chip";
  colsBtn.innerHTML = `<button>Columnas ▾</button><div class="dd">${TABLE_COLS.map(c=>`<label class="dd-item"><input type="checkbox" data-col="${c.key}" ${STATE.visibleCols[c.key]?"checked":""}> ${c.lbl}</label>`).join("")}</div>`;
  colsBtn.querySelector("button").addEventListener("click",(e)=>{e.stopPropagation(); colsBtn.querySelector(".dd").classList.toggle("open");});
  colsBtn.querySelectorAll("input").forEach(inp=> inp.addEventListener("change",()=>{ STATE.visibleCols[inp.dataset.col]=inp.checked; renderTable(); }));
  tb.appendChild(colsBtn);
  const clearBtn = document.createElement("button"); clearBtn.className="btn sm"; clearBtn.textContent="Limpiar filtros";
  clearBtn.addEventListener("click",()=>{ STATE.filters={estado:new Set(),anio:new Set(),prioridad:new Set(),quick:null}; STATE.search=""; renderTable(); });
  if(f.quick||f.mine||f.estado.size||f.anio.size||f.prioridad.size||STATE.search) tb.appendChild(clearBtn);
  const exportBtn = document.createElement("button"); exportBtn.className="btn sm"; exportBtn.textContent="Exportar Excel (CSV)";
  exportBtn.addEventListener("click", exportTableCSV);
  tb.appendChild(exportBtn);
  if(caret){ searchWrap.focus(); searchWrap.setSelectionRange(caret[0], caret[1]); }
  if(openIdx>=0){ const dd = tb.querySelectorAll(".dd")[openIdx]; if(dd) dd.classList.add("open"); }

  const cols = TABLE_COLS.filter(c=>STATE.visibleCols[c.key]);
  const head = document.getElementById("table-head");
  head.innerHTML = cols.map(c=>`<th data-col="${c.key}" aria-sort="${STATE.sort.col===c.key?(STATE.sort.dir===1?"ascending":"descending"):"none"}">${c.lbl}${STATE.sort.col===c.key?(STATE.sort.dir===1?" ↑":" ↓"):""}</th>`).join("");
  head.querySelectorAll("th").forEach(th=> th.addEventListener("click",()=>{
    const k = th.dataset.col;
    if(STATE.sort.col===k) STATE.sort.dir*=-1; else STATE.sort={col:k,dir:1};
    renderTable();
    enhance(head);
    head.querySelector(`th[data-col="${k}"]`)?.focus({preventScroll:true});
  }));
  const rows = filteredProcesses();
  const body = document.getElementById("table-body");
  body.innerHTML = rows.map(p=>`<tr data-id="${p.id}">${cols.map(c=>{
    let v = p[c.key];
    if(c.key==="fechaApertura") v = fmtDate(v);
    else if(c.key==="fechaVencimiento"){
      const urgente = v && p.estado!=="Archivado" && plazoInfo(v).kind;
      v = `<span class="due-cell">${fmtDate(v)}${urgente?plazoChip(v):""}</span>`;
    }
    else if(c.key==="estado") v = estadoBadge(p);
    else if(c.key==="prioridad") v = prioBadge(v);
    else v = esc(v||"");
    return `<td data-k="${c.key}">${v}</td>`;
  }).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" style="text-align:center;color:var(--text-muted);padding:30px;">Sin resultados. Crea un proceso o ajusta los filtros.</td></tr>`;
  body.querySelectorAll("tr[data-id]").forEach(tr=> tr.addEventListener("click",()=> openProcessModal(Number(tr.dataset.id))));
  document.getElementById("view-sub").textContent = rows.length + " proceso(s)";
}
function exportTableCSV(){
  const cols = TABLE_COLS.filter(c=>STATE.visibleCols[c.key]);
  const rows = filteredProcesses();
  // BOM + punto y coma: así Excel en español abre bien las tildes y separa las columnas.
  let csv = "\uFEFF"+cols.map(c=>`"${c.lbl}"`).join(";")+"\r\n";
  rows.forEach(p=>{ csv += cols.map(c=>`"${String(p[c.key]||"").replace(/"/g,'""')}"`).join(";")+"\r\n"; });
  downloadBlob(csv, "text/csv;charset=utf-8", `ocid_procesos_${todayStr()}.csv`);
  toast("Exportado a CSV (compatible con Excel)","ok");
}
function downloadBlob(content, mime, filename){
  const blob = new Blob([content],{type:mime});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 4000);
}

/* ============================================================
   10. CALENDARIO
   ============================================================ */
// Siempre desde el día 1: con setMonth directo, el 31 de enero + 1 mes saltaba a marzo.
function moveCalendar(delta){ const d = STATE.calDate; STATE.calDate = new Date(d.getFullYear(), d.getMonth()+delta, 1); }
document.getElementById("cal-prev").addEventListener("click",()=>{ moveCalendar(-1); renderCalendar(); });
document.getElementById("cal-next").addEventListener("click",()=>{ moveCalendar(1); renderCalendar(); });
document.getElementById("cal-today").addEventListener("click",()=>{ STATE.calDate=new Date(); renderCalendar(); });

async function renderCalendar(){
  const d = STATE.calDate; const y=d.getFullYear(), m=d.getMonth();
  document.getElementById("cal-label").textContent = d.toLocaleDateString("es-CO",{month:"long",year:"numeric"});
  const acts = await DB.all("actuaciones");
  const evByDay = {};
  acts.forEach(a=>{ if(!a.fecha) return; const lbl=(a.hora?a.hora+" · ":"")+(a.titulo||a.descripcion||"Actuación"); (evByDay[a.fecha]=evByDay[a.fecha]||[]).push({type:"act",label:lbl, pid:a.processId}); });
  STATE.processes.forEach(p=> getAllTerms(p).forEach(t=>{ if(!t.cumplido && t.fechaVence){ (evByDay[t.fechaVence]=evByDay[t.fechaVence]||[]).push({type:t.fechaVence<=todayStr()?"due":"soon",label:`${t.nombre} — ${p.radicado||"sin radicado"}`, pid:p.id}); } }));
  const first = new Date(y,m,1); const startWd = first.getDay(); const daysInMonth = new Date(y,m+1,0).getDate();
  const prevDays = new Date(y,m,0).getDate();
  let html = "";
  ["Dom","Lun","Mar","Mié","Jue","Vie","Sáb"].forEach(d2=> html+=`<div class="cal-dow">${d2}</div>`);
  for(let i=0;i<startWd;i++) html += `<div class="cal-cell other"><div class="dnum">${prevDays-startWd+i+1}</div></div>`;
  for(let day=1; day<=daysInMonth; day++){
    const key = ymd(new Date(y,m,day));
    const isToday = key===todayStr();
    const evs = (evByDay[key]||[]).slice(0,3);
    html += `<div class="cal-cell ${isToday?'today':''}"><div class="dnum">${day}</div>${evs.map(e=>`<div class="cal-evt ${e.type}" data-pid="${e.pid}" title="${esc(e.label)}">${esc(e.label)}</div>`).join("")}${(evByDay[key]||[]).length>3?`<div style="font-size:10px;color:var(--text-muted);">+${(evByDay[key]||[]).length-3} más</div>`:""}</div>`;
  }
  const total = startWd+daysInMonth; const rem = (7-(total%7))%7;
  for(let i=1;i<=rem;i++) html += `<div class="cal-cell other"><div class="dnum">${i}</div></div>`;
  const grid = document.getElementById("cal-grid"); grid.innerHTML = html;
  // En el celular las celdas solo muestran marcas; el detalle va en esta lista.
  const mes = ymd(first).slice(0,7);
  const agenda = document.getElementById("cal-agenda");
  agenda.innerHTML = Object.keys(evByDay).filter(k=>k.startsWith(mes)).sort().map(k=> evByDay[k].map(e=>`
    <div class="alert-row" data-pid="${e.pid}"><span class="ag-day">${Number(k.slice(8))}</span><div class="txt"><div class="cal-evt ${e.type}">${esc(e.label)}</div></div></div>`).join("")).join("")
    || `<div class="empty-hint">No hay eventos este mes.</div>`;
  document.getElementById("view-calendar").querySelectorAll("[data-pid]").forEach(el=> el.addEventListener("click",(e)=>{ e.stopPropagation(); openProcessModal(Number(el.dataset.pid)); }));
}

function openCalendarEventForm(){
  if(!STATE.processes.length){ toast("Primero crea al menos un proceso para poder vincular el evento","err"); return; }
  const options = [...STATE.processes].sort((a,b)=>(a.radicado||"").localeCompare(b.radicado||"")).map(p=>`<option value="${p.id}">${esc(p.radicado||"(sin radicado)")} — ${esc(p.investigado||"")}</option>`).join("");
  const overlay = smallModal("Nuevo evento de calendario", `
    <div class="field"><label class="field-label">Proceso (radicado)</label><select id="ce-proceso">${options}</select></div>
    <div class="field"><label class="field-label">Título del evento</label><input type="text" id="ce-titulo" placeholder="Ej: Audiencia de descargos / Declaración"></div>
    <div class="grid2">
      <div class="field"><label class="field-label">Fecha</label><input type="date" id="ce-fecha" value="${todayStr()}"></div>
      <div class="field"><label class="field-label">Hora (opcional)</label><input type="time" id="ce-hora"></div>
    </div>
    <div class="field"><label class="field-label">Responsable</label><input type="text" id="ce-responsable"></div>
    <div class="field"><label class="field-label">Descripción</label><textarea id="ce-desc" rows="3"></textarea></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn" id="ce-cancel">Cancelar</button><button class="btn primary" id="ce-save">Guardar evento</button></div>`);
  overlay.querySelector("#ce-cancel").addEventListener("click", ()=>overlay.remove());
  overlay.querySelector("#ce-save").addEventListener("click", async ()=>{
    const pid = Number(overlay.querySelector("#ce-proceso").value);
    const titulo = overlay.querySelector("#ce-titulo").value.trim();
    const fecha = overlay.querySelector("#ce-fecha").value || todayStr();
    const hora = overlay.querySelector("#ce-hora").value || "";
    if(!pid){ toast("Selecciona un proceso (radicado)","err"); return; }
    if(!titulo){ toast("El título del evento es obligatorio","err"); return; }
    await DB.add("actuaciones", { processId:pid, titulo, fecha, hora,
      responsable:overlay.querySelector("#ce-responsable").value.trim(), descripcion:overlay.querySelector("#ce-desc").value.trim(), completado:false });
    await logHistorial(pid, `Evento de calendario agregado: ${titulo} (${fmtDate(fecha)}${hora?" "+hora:""})`);
    overlay.remove(); toast("Evento agregado al calendario","ok");
    await refreshAll();
  });
}
document.getElementById("cal-add-event").addEventListener("click", openCalendarEventForm);
document.getElementById("btn-dash-add-event").addEventListener("click", openCalendarEventForm);

/* ============================================================
   11. ESTADÍSTICAS
   ============================================================ */
function renderBarGroup(containerId, counts){
  const max = Math.max(1, ...Object.values(counts));
  const el = document.getElementById(containerId);
  const entries = Object.entries(counts).sort((a,b)=>b[1]-a[1]);
  el.innerHTML = entries.length? entries.map(([k,v])=>`
    <div class="bar-row"><div class="lbl" title="${esc(k)}">${esc(k)}</div><div class="bar-track"><div class="bar-fill" style="width:${(v/max*100)}%"></div></div><div class="val">${v}</div></div>`).join("")
    : `<div class="empty-hint">Sin datos aún.</div>`;
}
async function renderStats(){
  const ps = STATE.processes;
  const byEstado={}, byAnio={}, byPrioridad={};
  let vencidos=0, proximos=0;
  ps.forEach(p=>{
    byEstado[p.estado||"Sin estado"]=(byEstado[p.estado||"Sin estado"]||0)+1;
    if(p.fechaApertura){ const y=new Date(p.fechaApertura+"T00:00:00").getFullYear(); byAnio[y]=(byAnio[y]||0)+1; }
    byPrioridad[p.prioridad||"Sin prioridad"]=(byPrioridad[p.prioridad||"Sin prioridad"]||0)+1;
    if(getOverdueTerms(p).length) vencidos++;
    if(getUpcomingTerms(p,7).length) proximos++; // un proceso vencido también puede tener otro término próximo
  });
  renderBarGroup("stat-estado", byEstado);
  renderBarGroup("stat-anio", byAnio);
  renderBarGroup("stat-prioridad", byPrioridad);

  const archivados = ps.filter(p=>p.estado==="Archivado");
  // Tiempo hasta archivo: apertura → fecha de archivo REAL (campo fechaArchivo).
  // Ya no se usa la última edición como cierre, porque cualquier cambio posterior la movía.
  // Los archivados antiguos sin fecha de archivo no entran al promedio hasta que se les complete.
  let avgDays = "—";
  const closedWithDates = archivados.filter(p=>p.fechaApertura && p.fechaArchivo);
  const sinFechaArchivo = archivados.length - closedWithDates.length;
  if(closedWithDates.length){
    const totalDays = closedWithDates.reduce((s,p)=> s + Math.max(0,(new Date(p.fechaArchivo+"T00:00:00")-new Date(p.fechaApertura+"T00:00:00"))/86400000), 0);
    avgDays = Math.round(totalDays/closedWithDates.length)+" días";
    if(sinFechaArchivo>0) avgDays += ` <span style="color:var(--text-muted);font-weight:400;">(${closedWithDates.length} de ${archivados.length} archivados; faltan ${sinFechaArchivo} sin fecha de archivo)</span>`;
  } else if(archivados.length){
    avgDays = `<span style="color:var(--text-muted);font-weight:400;">sin datos: ${archivados.length} archivado(s) sin fecha de archivo</span>`;
  }

  // KPIs principales arriba
  const kpis = [
    {lbl:"Total procesos", val:ps.length},
    {lbl:"Activos", val:ps.length-archivados.length},
    {lbl:"Vencidos ahora", val:vencidos},
    {lbl:"Vencen en 7 días hábiles", val:proximos},
    {lbl:"Archivados", val:archivados.length},
  ];
  document.getElementById("stat-kpi-row").innerHTML = kpis.map(k=>`<div class="card kpi"><div class="lbl">${esc(k.lbl)}</div><div class="val">${k.val}</div></div>`).join("");

  document.getElementById("stat-resumen").innerHTML = `
    Total histórico: <b>${ps.length}</b> procesos.<br>
    Activos: <b>${ps.length-archivados.length}</b> · Archivados: <b>${archivados.length}</b>.<br>
    Con términos vencidos ahora mismo: <b>${vencidos}</b> · Por vencer en 7 días hábiles: <b>${proximos}</b>.<br>
    Tiempo promedio estimado hasta archivo: <b>${avgDays}</b>.`;

  // Carga de trabajo por usuario (solo admin, porque solo el admin puede ver
  // las asignaciones de todo el equipo — a un usuario normal RLS solo le
  // deja ver sus propias asignaciones).
  const cargaCard = document.getElementById("stat-carga-card");
  if(STATE.me && STATE.me.role==="admin"){
    const [{ data: profiles }, { data: asigns }] = await Promise.all([
      sbClient.from("profiles").select("id,email"),
      sbClient.from("process_assignments").select("process_id,user_id"),
    ]);
    const emailById = {}; (profiles||[]).forEach(p=> emailById[p.id]=p.email);
    const countByUser = {};
    (asigns||[]).forEach(a=>{ const email = emailById[a.user_id]||"desconocido"; countByUser[email]=(countByUser[email]||0)+1; });
    const sinAsignar = ps.filter(p=> !(asigns||[]).some(a=>a.process_id===p.id)).length;
    if(sinAsignar>0) countByUser["Sin asignar"] = sinAsignar;
    cargaCard.classList.remove("hidden");
    renderBarGroup("stat-carga", countByUser);
  } else {
    cargaCard.classList.add("hidden");
  }
}

/* ============================================================
   12. BÚSQUEDA GLOBAL / COMMAND PALETTE (Ctrl+K)
   ============================================================ */
const paletteOverlay = document.getElementById("palette-overlay");
const paletteInput = document.getElementById("palette-input");
function openPalette(){ paletteOverlay.classList.add("open"); paletteInput.value=""; paletteInput.focus(); renderPaletteResults(""); }
function closePalette(){ paletteOverlay.classList.remove("open"); }
document.getElementById("btn-open-palette").addEventListener("click", openPalette);
paletteOverlay.addEventListener("click",(e)=>{ if(e.target===paletteOverlay) closePalette(); });
document.addEventListener("keydown",(e)=>{
  if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="k"){ e.preventDefault(); openPalette(); }
  if(e.key==="Escape"){
    // Solo cierra la ventana que está encima de todas.
    if(paletteOverlay.classList.contains("open")) return closePalette();
    const small = [...document.querySelectorAll(".small-modal-overlay")].pop();
    if(small){ if(!small.dataset.locked) small.remove(); return; }
    if(globalTasksOverlay.classList.contains("open")) return closeGlobalTasks();
    if(docViewerOverlay.classList.contains("open")) return closeDocViewer();
    closeModal();
  }
});
paletteInput.addEventListener("input", ()=> renderPaletteResults(paletteInput.value));
function renderPaletteResults(q){
  q = q.toLowerCase();
  const res = STATE.processes.filter(p=> !q || [p.radicado,p.investigado,p.quejoso,p.resumen,p.observaciones].some(v=>(v||"").toLowerCase().includes(q))).slice(0,20);
  const el = document.getElementById("palette-results");
  el.innerHTML = res.length? res.map(p=>`<div class="pal-item" data-id="${p.id}"><span class="dot-ind ${getOverdueTerms(p).length?'red':'green'}"></span><div><div class="t1">${esc(p.radicado||"(sin radicado)")} · ${esc(p.investigado||"")}</div><div class="t2">${esc(p.estado||"")}</div></div></div>`).join("") : `<div class="empty-hint">Sin coincidencias.</div>`;
  el.querySelectorAll(".pal-item").forEach(it=> it.addEventListener("click",()=>{ closePalette(); openProcessModal(Number(it.dataset.id)); }));
}

/* ============================================================
   13. MODAL DE PROCESO (crear / ver / editar)
   ============================================================ */
const modalOverlay = document.getElementById("modal-overlay");
const modalEl = document.getElementById("process-modal");
let modalReturnFocus = null;
function closeModal(){
  const wasOpen = modalOverlay.classList.contains("open");
  modalOverlay.classList.remove("open"); modalEl.innerHTML=""; STATE.currentProcessId=null;
  if(wasOpen && modalReturnFocus && modalReturnFocus.isConnected) modalReturnFocus.focus({preventScroll:true});
  modalReturnFocus = null;
}
modalOverlay.addEventListener("click",(e)=>{ if(e.target===modalOverlay) closeModal(); });
document.getElementById("btn-new-process").addEventListener("click", ()=> openProcessModal(null));

function emptyProcess(){
  return { radicado:"", investigado:"", quejoso:"", quejosoTipo:"Quejoso",
    fechaApertura: todayStr(), fechaVencimiento:"", estado:ESTADOS[0],
    resumen:"", observaciones:"", prioridad:"Media", terminos:[], favorito:false,
    creadoEn:new Date().toISOString(), actualizadoEn:new Date().toISOString() };
}

async function openProcessModal(id){
  STATE.currentProcessId = id;
  STATE.currentTab = "resumen";
  STATE.resumenEditMode = false;
  const p = id ? STATE.processes.find(x=>x.id===id) : emptyProcess();
  if(!p){ STATE.currentProcessId = null; toast("Ese proceso ya no existe o no tienes acceso","err"); return; }
  if(!modalOverlay.classList.contains("open")) modalReturnFocus = document.activeElement;
  await renderProcessModal(p, id);
  modalOverlay.classList.add("open");
  modalEl.focus({preventScroll:true});
}

async function renderProcessModal(p, id){
  const isNew = !id;
  const isAdmin = STATE.me && STATE.me.role === "admin";
  modalEl.classList.toggle("fullscreen", !isNew);
  modalOverlay.classList.toggle("fullscreen-mode", !isNew);
  modalEl.innerHTML = `
    <div class="modal-head">
      <h2>${isNew? "Nuevo proceso" : (esc(p.radicado)||"Proceso sin radicado")}</h2>
      ${!isNew?`${estadoBadge(p)}${prioBadge(p.prioridad)}`:""}
      <div class="spacer" style="flex:1"></div>
      ${!isNew?`<button class="btn sm ghost" id="btn-edit-process" title="Editar este proceso">✎ Editar</button>`:""}
      ${!isNew?`<button class="btn sm ghost" id="btn-share-process" title="Compartir con clave">🔗 Compartir</button>`:""}
      ${(!isNew && isAdmin)?`<button class="btn sm danger" id="btn-delete-process">Eliminar</button>`:""}
      <button class="btn sm ghost close-x" id="btn-close-modal" aria-label="Cerrar">✕</button>
    </div>
    ${!isNew?`<div class="tabs" id="modal-tabs">
      <div class="tab active" data-tab="resumen">Resumen</div>
      <div class="tab" data-tab="actuaciones">Actuaciones</div>
      <div class="tab" data-tab="documentos">Documentos</div>
      <div class="tab" data-tab="personas">Personas</div>
      <div class="tab" data-tab="terminos">Términos</div>
      <div class="tab" data-tab="tareas">Tareas</div>
      <div class="tab" data-tab="notas">Notas</div>
      <div class="tab" data-tab="acceso">Acceso</div>
      <div class="tab" data-tab="historial">Historial</div>
    </div>`:""}
    <div class="modal-body" id="modal-body"></div>`;
  document.getElementById("btn-close-modal").addEventListener("click", closeModal);
  if(!isNew){
    document.getElementById("btn-delete-process")?.addEventListener("click", ()=>deleteProcess(id));
    document.getElementById("btn-edit-process").addEventListener("click", ()=>{
      STATE.currentTab = "resumen";
      STATE.resumenEditMode = true;
      modalEl.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));
      modalEl.querySelector('.tab[data-tab="resumen"]').classList.add("active");
      markSelectedTab();
      renderTabBody(p, id);
    });
    document.getElementById("btn-share-process").addEventListener("click", ()=> openShareDialog(id));
    modalEl.querySelectorAll(".tab").forEach(t=> t.addEventListener("click",()=>{
      modalEl.querySelectorAll(".tab").forEach(x=>x.classList.remove("active")); t.classList.add("active");
      markSelectedTab();
      STATE.currentTab = t.dataset.tab; renderTabBody(p, id);
    }));
  }
  renderTabBody(p, id);
}

async function renderTabBody(p, id){
  // Usar siempre la versión más reciente: "p" es la de cuando se abrió la ventana.
  if(id) p = STATE.processes.find(x=>x.id===id) || p;
  const body = document.getElementById("modal-body");
  const isNew = !id;
  if(isNew){ body.innerHTML = resumenFormHTML(p); bindResumenForm(p, id); return; }
  if(STATE.currentTab==="resumen"){
    if(STATE.resumenEditMode){ body.innerHTML = resumenFormHTML(p); bindResumenForm(p, id); }
    else { body.innerHTML = resumenViewHTML(p); }
    return;
  }
  if(STATE.currentTab==="actuaciones"){ body.innerHTML = `<div id="tl-wrap"></div>`; await renderActuacionesTab(id); return; }
  if(STATE.currentTab==="documentos"){ body.innerHTML = `<div id="doc-wrap"></div>`; await renderDocumentosTab(id); return; }
  if(STATE.currentTab==="personas"){ body.innerHTML = `<div id="per-wrap"></div>`; await renderPersonasTab(id); return; }
  if(STATE.currentTab==="terminos"){ body.innerHTML = `<div id="term-wrap"></div>`; renderTerminosTab(p, id); return; }
  if(STATE.currentTab==="tareas"){ body.innerHTML = `<div id="tareas-wrap"></div>`; await renderTareasTab(id); return; }
  if(STATE.currentTab==="notas"){ body.innerHTML = `<div id="notas-wrap"></div>`; await renderNotasTab(id); return; }
  if(STATE.currentTab==="acceso"){ body.innerHTML = `<div id="acceso-wrap"></div>`; await renderAccesoTab(id); return; }
  if(STATE.currentTab==="historial"){ body.innerHTML = `<div id="hist-wrap"></div>`; await renderHistorialTab(id); return; }
}

function fieldView(label, value){
  const has = value !== undefined && value !== null && String(value).trim() !== "";
  return `<div class="view-field"><div class="vl">${esc(label)}</div><div class="vv ${has?"":"empty"}">${has? esc(value) : "— sin dato —"}</div></div>`;
}
function timelineHTML(p){
  const idxActual = FECHAS_FLUJO.findIndex(f=>ESTADO_A_FECHA[p.estado]===f.key);
  const dias = (a,b)=> Math.round((new Date(b+"T00:00:00")-new Date(a+"T00:00:00"))/86400000);
  let prevFecha = null;
  const steps = FECHAS_FLUJO.map((f,i)=>{
    const fecha = p[f.key];
    const cls = fecha ? (i===idxActual?"current":"done") : (i===idxActual?"current":"pending");
    let gap = "";
    if(fecha && prevFecha){ const d = dias(prevFecha,fecha); gap = `<div class="tlv-gap">${d>=0?"+":""}${d} d</div>`; }
    if(fecha) prevFecha = fecha;
    const icon = fecha ? "✓" : (i===idxActual ? "●" : String(i+1));
    return `<div class="tlv-step ${cls}">
      <div class="tlv-dot">${icon}</div>
      <div class="tlv-label">${esc(f.label.replace("Fecha de ","").replace(/^./,c=>c.toUpperCase()))}</div>
      <div class="tlv-date">${fecha? esc(fmtDate(fecha)) : "Pendiente"}</div>
      ${gap}
    </div>`;
  }).join("");

  // Barra de plazo: apertura → vencimiento, con marcador de hoy
  let plazo = "";
  if(p.fechaApertura && p.fechaVencimiento){
    const t0 = new Date(p.fechaApertura+"T00:00:00").getTime(), t1 = new Date(p.fechaVencimiento+"T00:00:00").getTime();
    const pct = Math.max(0, Math.min(100, ((Date.now()-t0)/Math.max(1,t1-t0))*100));
    const cerrado = p.estado==="Archivado";
    const vencido = !cerrado && p.fechaVencimiento < todayStr();
    const info = plazoInfo(p.fechaVencimiento);
    const tono = cerrado?"ok":vencido?"bad":(info.kind?"warn":"ok");
    const txt = cerrado ? "Proceso archivado" : info.txt;
    plazo = `<div class="tlv-plazo ${tono}">
      <div class="tlv-plazo-head"><span>Plazo del proceso</span><b>${txt}</b></div>
      <div class="tlv-bar"><div class="tlv-fill" style="width:${cerrado?100:pct}%"></div>${cerrado?"":`<div class="tlv-today" style="left:${pct}%"><span style="transform:translateX(-${pct}%)">Hoy</span></div>`}</div>
      <div class="tlv-plazo-ends"><span>${esc(fmtDate(p.fechaApertura))}</span><span>${esc(fmtDate(p.fechaVencimiento))}</span></div>
    </div>`;
  }
  return `<div class="tlv">${plazo}<div class="tlv-track">${steps}</div></div>`;
}

function resumenViewHTML(p){
  return `
    ${timelineHTML(p)}
    <div class="grid2" style="margin-top:18px;">
      ${fieldView("Radicado", p.radicado)}
      ${fieldView("Investigado", p.investigado)}
      ${fieldView(p.quejosoTipo==="Informante"?"Informante":"Quejoso", p.quejoso)}
      ${fieldView("Prioridad", p.prioridad)}
    </div>
    ${fieldView("Resumen del proceso", p.resumen)}
    ${fieldView("Observaciones", p.observaciones)}
    <div style="margin-top:14px;font-size:11.5px;color:var(--text-muted);">Última actualización: ${p.actualizadoEn? new Date(p.actualizadoEn).toLocaleString("es-CO") : "—"}</div>`;
}

function resumenFormHTML(p){
  return `
    <div class="grid2">
      <div class="field"><label class="field-label">Radicado</label><input type="text" id="f-radicado" value="${esc(p.radicado)}"></div>
      <div class="field"><label class="field-label">Investigado</label><input type="text" id="f-investigado" value="${esc(p.investigado)}"></div>
      <div class="field">
        <label class="field-label">Quejoso / Informante</label>
        <div style="display:flex;gap:8px;">
          <select id="f-quejosoTipo" style="max-width:150px;flex:0 0 auto;">
            <option value="Quejoso" ${p.quejosoTipo!=="Informante"?"selected":""}>Quejoso</option>
            <option value="Informante" ${p.quejosoTipo==="Informante"?"selected":""}>Informante</option>
          </select>
          <input type="text" id="f-quejoso" value="${esc(p.quejoso)}" placeholder="Nombre">
        </div>
      </div>
      <div class="field"><label class="field-label">Fecha de apertura</label><input type="date" id="f-fechaApertura" value="${p.fechaApertura||""}"></div>
      <div class="field">
        <label class="field-label">Fecha de vencimiento</label>
        <div style="display:flex;gap:6px;align-items:center;">
          <input type="date" id="f-fechaVencimiento" value="${p.fechaVencimiento||""}" style="flex:1;">
          <button type="button" class="btn sm" id="f-venc-3m" title="Sumar 3 meses desde la fecha de apertura (o desde hoy si no hay apertura)">+3 meses</button>
          <button type="button" class="btn sm" id="f-venc-6m" title="Sumar 6 meses desde la fecha de apertura (o desde hoy si no hay apertura)">+6 meses</button>
        </div>
      </div>
      <div class="field"><label class="field-label">Estado</label><select id="f-estado">${ESTADOS.map(e=>`<option ${p.estado===e?"selected":""}>${e}</option>`).join("")}</select>
        ${p.motivoArchivo==="Inhibitorio"&&p.estado==="Archivado"?`<div style="font-size:11px;color:var(--text-muted);margin-top:5px;">⚠️ Archivado automáticamente por Inhibitorio. Cambia el estado a otra opción distinta de "Archivado"/"Inhibitorio" para reactivarlo.</div>`:""}
      </div>
      <div class="field"><label class="field-label">Prioridad</label><select id="f-prioridad">${["Alta","Media","Baja"].map(x=>`<option ${p.prioridad===x?"selected":""}>${x}</option>`).join("")}</select></div>
    </div>
    <div class="section-title" style="margin-top:6px;">Línea de tiempo procesal <span style="font-weight:400;font-size:11px;color:var(--text-muted);">(informe → indagación → investigación → pliego / archivo; se conservan todas las fechas)</span></div>
    <div class="grid2">
      ${FECHAS_FLUJO.map(f=>`<div class="field"><label class="field-label">${f.label}</label><input type="date" id="f-${f.key}" value="${p[f.key]||""}"></div>`).join("")}
    </div>
    <div class="field"><label class="field-label">Resumen del proceso</label><textarea id="f-resumen" rows="3" placeholder="Breve descripción del caso, para entenderlo de un vistazo">${esc(p.resumen)}</textarea></div>
    <div class="field"><label class="field-label">Observaciones</label><textarea id="f-observaciones" rows="4">${esc(p.observaciones)}</textarea></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button class="btn" id="btn-cancel-form">Cancelar</button>
      <button class="btn primary" id="btn-save-process">Guardar proceso</button>
    </div>`;
}
function bindResumenForm(p, id){
  const cancelBtn = document.getElementById("btn-cancel-form");
  if(cancelBtn) cancelBtn.addEventListener("click", ()=>{
    if(id){ STATE.resumenEditMode = false; renderTabBody(p, id); }
    else closeModal();
  });
  function addMonthsToVencimiento(months){
    const baseStr = document.getElementById("f-fechaApertura").value || todayStr();
    const base = new Date(baseStr+"T00:00:00");
    const dia = base.getDate();
    base.setMonth(base.getMonth()+months);
    if(base.getDate()!==dia) base.setDate(0); // el mes destino no tiene ese día (30 nov + 3 meses): último día del mes
    document.getElementById("f-fechaVencimiento").value = ymd(base);
  }
  document.getElementById("f-venc-3m").addEventListener("click", ()=>addMonthsToVencimiento(3));
  document.getElementById("f-venc-6m").addEventListener("click", ()=>addMonthsToVencimiento(6));
  const saveBtn = document.getElementById("btn-save-process");
  saveBtn.addEventListener("click", async ()=>{
    const val = k=>document.getElementById("f-"+k).value.trim();
    const updated = {
      ...p, radicado:val("radicado"),
      investigado:val("investigado"), quejoso:val("quejoso"), quejosoTipo:val("quejosoTipo"),
      fechaApertura:val("fechaApertura"), fechaVencimiento:val("fechaVencimiento"), estado:val("estado"),
      prioridad:val("prioridad"),
      resumen:document.getElementById("f-resumen").value.trim(),
      observaciones:document.getElementById("f-observaciones").value.trim(),
      actualizadoEn:new Date().toISOString()
    };
    FECHAS_FLUJO.forEach(f=>{ updated[f.key] = val(f.key) || null; });
    if(!updated.radicado){ toast("Ingresa al menos el radicado","err"); return; }
    saveBtn.disabled = true; // evita crear el proceso dos veces con doble clic
    let autoArchived = false;
    if(updated.estado==="Inhibitorio"){
      updated.estado = "Archivado";
      updated.motivoArchivo = "Inhibitorio";
      autoArchived = true;
    } else if(updated.motivoArchivo && updated.estado!=="Archivado"){
      // si el proceso cambia de estado manualmente, se limpia el motivo de archivo automático
      updated.motivoArchivo = "";
    }
    // Flujo de fechas: al cambiar a una etapa, se sella su fecha (hoy) si aún no tiene una.
    // Nunca se borran las fechas de etapas anteriores.
    if(p.estado !== updated.estado || !id){
      const campo = ESTADO_A_FECHA[updated.estado];
      if(campo && !updated[campo]) updated[campo] = todayStr();
    }
    if(updated.estado==="Archivado" && !updated.fechaArchivo) updated.fechaArchivo = todayStr();
    // Si el estado cambió (se pasó a una nueva etapa procesal), los términos
    // manuales que quedaron pendientes de la etapa anterior ya no aplican:
    // se marcan como cumplidos para que no sigan apareciendo como "vencidos"
    // en la tabla y las alertas, arrastrando al proceso con ellos.
    let terminosAutoCompletados = 0;
    if(id && p.estado !== updated.estado && Array.isArray(updated.terminos) && updated.terminos.length){
      updated.terminos = updated.terminos.map(t=>{
        if(!t.cumplido){ terminosAutoCompletados++; return { ...t, cumplido:true }; }
        return t;
      });
    }
    if(id){
      try{
        const campos = {};
        ["radicado","investigado","quejoso","quejosoTipo","fechaApertura","fechaVencimiento","estado","prioridad","resumen","observaciones","motivoArchivo","actualizadoEn",
          ...FECHAS_FLUJO.map(f=>f.key)].forEach(k=>{ if(updated[k]!==undefined) campos[k] = updated[k]; });
        if(terminosAutoCompletados>0) campos.terminos = updated.terminos;
        await DB.patch("processes", id, campos);
        let histMsg = autoArchived? "Estado marcado como Inhibitorio → proceso archivado automáticamente" : "Información general actualizada";
        if(terminosAutoCompletados>0) histMsg += ` (${terminosAutoCompletados} término(s) de la etapa anterior marcados como cumplidos automáticamente)`;
        await logHistorial(id, histMsg);
        toast(autoArchived? "Proceso archivado automáticamente (Inhibitorio)" : (terminosAutoCompletados>0? `Proceso guardado (${terminosAutoCompletados} término(s) vencidos de la etapa anterior se marcaron como cumplidos)` : "Proceso guardado"),"ok");
        await refreshAll();
        openProcessModal(id);
      }catch(err){ toast("No se pudo guardar: "+(err.message||err),"err"); saveBtn.disabled = false; }
    } else {
      try{
        const newId = await createProcess(updated);
        if(STATE.me.role==="admin"){ // a los demás usuarios se lo asigna la base de datos
          const { error: asErr } = await sbClient.from("process_assignments").insert({process_id:newId, user_id:STATE.me.id});
          if(asErr) console.error("No se pudo autoasignar el proceso", asErr);
        }
        await logHistorial(newId, autoArchived? "Proceso creado y archivado automáticamente (Inhibitorio)" : "Proceso creado");
        toast(autoArchived? "Proceso archivado automáticamente (Inhibitorio)" : "Proceso creado","ok");
        closeModal();
        await refreshAll();
      }catch(err){ toast("No se pudo crear el proceso: "+(err.message||err),"err"); saveBtn.disabled = false; }
    }
  });
}
async function deleteProcess(id){
  if(!confirm("¿Eliminar este proceso y toda su información asociada? Esta acción no se puede deshacer.")) return;
  // Los archivos se borran aparte; lo demás (actuaciones, notas, tareas...) lo borra la base de datos en cascada.
  const paths = (await DB.byIndex("documentos","processId",id)).map(d=>d.storage_path).filter(Boolean);
  await DB.del("processes", id);
  if(paths.length){
    const { error } = await sbClient.storage.from(DOCS_BUCKET).remove(paths);
    if(error) toast("El proceso se eliminó, pero algunos archivos no: "+error.message,"err");
  }
  toast("Proceso eliminado","ok");
  closeModal();
  await refreshAll();
}

/* ---- Acceso: asignar el proceso a perfiles de usuario ---- */
async function renderAccesoTab(id){
  const wrap = document.getElementById("acceso-wrap");
  const isAdmin = STATE.me && STATE.me.role === "admin";
  const [{ data: profiles, error: perr }, { data: asigns, error: aerr }] = await Promise.all([
    sbClient.from("profiles").select("id,email,role").order("email"),
    sbClient.from("process_assignments").select("user_id").eq("process_id", id),
  ]);
  if(perr || aerr){ wrap.innerHTML = `<div class="empty-hint">No se pudo cargar la información de acceso.</div>`; return; }
  const assignedIds = new Set((asigns||[]).map(a=>a.user_id));
  if(!isAdmin){
    const assignedEmails = (profiles||[]).filter(p=>assignedIds.has(p.id)).map(p=>p.email);
    wrap.innerHTML = `
      <div class="section-title">Usuarios con acceso a este proceso</div>
      ${assignedEmails.length? assignedEmails.map(e=>`<div class="access-row">${esc(e)}</div>`).join("") : `<div class="empty-hint">Nadie más tiene este proceso asignado todavía.</div>`}
      <div class="empty-hint" style="text-align:left;margin-top:10px;">Solo un administrador puede cambiar las asignaciones.</div>`;
    return;
  }
  wrap.innerHTML = `
    <div class="section-title">Asignar este proceso a</div>
    ${(profiles||[]).map(p=>`
      <div class="access-row">
        <input type="checkbox" data-assign-user="${p.id}" ${assignedIds.has(p.id)?"checked":""}>
        <div style="flex:1;">${esc(p.email)}</div>
        <span class="badge tag">${p.role==="admin"?"Administrador":"Usuario"}</span>
      </div>`).join("") || `<div class="empty-hint">No hay usuarios creados todavía.</div>`}`;
  wrap.querySelectorAll("[data-assign-user]").forEach(chk=> chk.addEventListener("change", async ()=>{
    const userId = chk.dataset.assignUser;
    if(chk.checked){
      const { error } = await sbClient.from("process_assignments").insert({process_id:id, user_id:userId});
      if(error){ toast("No se pudo asignar: "+error.message,"err"); chk.checked=false; return; }
      toast("Usuario asignado","ok");
    } else {
      const { error } = await sbClient.from("process_assignments").delete().eq("process_id",id).eq("user_id",userId);
      if(error){ toast("No se pudo quitar el acceso: "+error.message,"err"); chk.checked=true; return; }
      toast("Acceso removido","ok");
    }
  }));
}

/* ---- Compartir con clave (usuarios sin cuenta) ---- */
function openShareDialog(id){
  const overlay = smallModal("Compartir proceso", `
    <p style="font-size:12.5px;color:var(--text-muted);line-height:1.6;margin-top:0;">
      Genera un enlace de solo lectura para alguien SIN cuenta en el sistema. Tú eliges la clave ahora mismo;
      la persona necesitará el enlace Y la clave para poder verlo.
    </p>
    <div class="field"><label class="field-label">Clave de acceso para este enlace</label><input type="text" id="share-password" placeholder="Ej: idsn2026"></div>
    <div class="field"><label class="field-label">Enlace del expediente (ej. Google Drive)</label><input type="text" id="share-link-expediente" placeholder="https://drive.google.com/..."></div>
    <div class="field"><label class="field-label">Enlace de anexos (ej. Google Drive)</label><input type="text" id="share-link-anexos" placeholder="https://drive.google.com/..."></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn" id="share-cancel">Cancelar</button><button class="btn primary" id="share-create">Generar enlace</button></div>
    <div id="share-result" class="hidden" style="margin-top:16px;">
      <label class="field-label">Enlace para compartir</label>
      <div style="display:flex;gap:6px;margin-bottom:10px;"><input type="text" id="share-url" readonly><button class="btn sm" id="share-copy-url">Copiar</button></div>
      <div class="empty-hint" style="text-align:left;">Envía el enlace y la clave por canales distintos (ej. enlace por correo, clave por WhatsApp) para mayor seguridad.</div>
    </div>`);
  overlay.querySelector("#share-cancel").addEventListener("click", ()=>overlay.remove());
  overlay.querySelector("#share-create").addEventListener("click", async ()=>{
    const password = overlay.querySelector("#share-password").value.trim();
    const linkExpediente = overlay.querySelector("#share-link-expediente").value.trim();
    const linkAnexos = overlay.querySelector("#share-link-anexos").value.trim();
    if(!password || password.length<4){ toast("Escribe una clave de al menos 4 caracteres","err"); return; }
    const { data: token, error } = await sbClient.rpc("create_share_link", {
      p_process_id:id, p_password:password,
      p_enlace_expediente: linkExpediente||null,
      p_enlace_anexos: linkAnexos||null,
    });
    if(error){ toast("No se pudo generar el enlace: "+error.message,"err"); return; }
    const baseUrl = location.origin + location.pathname.replace(/index\.html$/,"");
    const url = `${baseUrl}compartido.html?token=${token}`;
    overlay.querySelector("#share-url").value = url;
    overlay.querySelector("#share-result").classList.remove("hidden");
    toast("Enlace generado","ok");
  });
  overlay.addEventListener("click",(e)=>{
    if(e.target && e.target.id==="share-copy-url"){
      const inp = overlay.querySelector("#share-url");
      inp.select(); document.execCommand("copy");
      toast("Enlace copiado","ok");
    }
  });
}

/* ---- Actuaciones (timeline) ---- */
async function renderActuacionesTab(id){
  const acts = (await DB.byIndex("actuaciones","processId",id)).sort((a,b)=>(a.fecha||"").localeCompare(b.fecha||""));
  const wrap = document.getElementById("tl-wrap");
  wrap.innerHTML = `
    <div style="display:flex;justify-content:flex-end;margin-bottom:14px;"><button class="btn sm primary" id="btn-add-act">+ Agregar actuación</button></div>
    <div class="timeline">${acts.length? acts.map(a=>{
      const overdue = a.fecha && a.fecha < todayStr() && !a.completado;
      return `<div class="tl-item ${a.completado?'done':(overdue?'overdue':'')}"><div class="tl-dot"></div><div class="tl-card">
        <div class="tl-top"><div class="tl-title">${esc(a.titulo)}</div><div style="display:flex;align-items:center;gap:8px;"><div class="tl-date">${fmtDate(a.fecha)}${a.hora?` · ${esc(a.hora)}`:""}</div><button class="btn sm ghost" data-toggle-act="${a.id}" title="${a.completado?"Volver a marcar como pendiente":"Marcar como cumplida (deja de generar avisos)"}">${a.completado?"↺ Pendiente":"✓ Cumplida"}</button><button class="btn sm ghost" data-del-act="${a.id}" title="Eliminar actuación">✕</button></div></div>
        <div class="tl-desc">${esc(a.descripcion||"")}</div>
        <div class="tl-meta"><span>👤 ${esc(a.responsable||"—")}</span>${a.documentoNombre?`<span>📎 ${esc(a.documentoNombre)}</span>`:""}</div>
      </div></div>`;
    }).join("") : `<div class="empty-hint">Aún no hay actuaciones registradas.</div>`}</div>`;
  document.getElementById("btn-add-act").addEventListener("click", ()=> openActuacionForm(id));
  wrap.querySelectorAll("[data-toggle-act]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const a = acts.find(x=>x.id===Number(btn.dataset.toggleAct));
    btn.disabled = true;
    await DB.patch("actuaciones", a.id, { completado: !a.completado });
    await logHistorial(id, `Actuación "${a.titulo}" marcada como ${a.completado?"pendiente":"cumplida"}`);
    await renderActuacionesTab(id);
  }));
  wrap.querySelectorAll("[data-del-act]").forEach(btn=> btn.addEventListener("click", async ()=>{
    if(!confirm("¿Eliminar esta actuación del calendario? Esta acción no se puede deshacer.")) return;
    const actId = Number(btn.dataset.delAct);
    await DB.del("actuaciones", actId);
    await logHistorial(id, "Actuación eliminada del calendario");
    toast("Actuación eliminada","ok");
    await refreshAll();
    await renderActuacionesTab(id);
  }));
}
function openActuacionForm(id){
  const overlay = smallModal("Nueva actuación", `
    <div class="field"><label class="field-label">Título</label><input type="text" id="a-titulo" placeholder="Ej: Auto de pruebas / Declaración"></div>
    <div class="grid2">
      <div class="field"><label class="field-label">Fecha</label><input type="date" id="a-fecha" value="${todayStr()}"></div>
      <div class="field"><label class="field-label">Hora (opcional)</label><input type="time" id="a-hora"></div>
    </div>
    <div class="field"><label class="field-label">Responsable</label><input type="text" id="a-responsable"></div>
    <div class="field"><label class="field-label">Descripción</label><textarea id="a-desc" rows="3"></textarea></div>
    <div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn" id="a-cancel">Cancelar</button><button class="btn primary" id="a-save">Guardar</button></div>`);
  overlay.querySelector("#a-cancel").addEventListener("click", ()=>overlay.remove());
  overlay.querySelector("#a-save").addEventListener("click", async ()=>{
    const titulo = overlay.querySelector("#a-titulo").value.trim();
    if(!titulo){ toast("El título es obligatorio","err"); return; }
    await DB.add("actuaciones", { processId:id, titulo, fecha:overlay.querySelector("#a-fecha").value||todayStr(),
      hora:overlay.querySelector("#a-hora").value||"",
      responsable:overlay.querySelector("#a-responsable").value.trim(), descripcion:overlay.querySelector("#a-desc").value.trim(), completado:false });
    await logHistorial(id, `Actuación agregada: ${titulo}`);
    overlay.remove(); toast("Actuación agregada","ok");
    await refreshAll(); await renderActuacionesTab(id);
  });
  return overlay;
}
function smallModal(title, bodyHTML, opts = {}){
  const ov = document.createElement("div"); ov.className="small-modal-overlay open";
  ov.style.cssText="position:fixed;inset:0;background:rgba(10,12,16,.5);display:flex;align-items:center;justify-content:center;z-index:250;padding:24px;";
  ov.innerHTML = `<div class="modal small" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head"><h2>${esc(title)}</h2><button class="btn sm ghost close-x" id="sm-close" aria-label="Cerrar">✕</button></div><div class="modal-body">${bodyHTML}</div></div>`;
  document.body.appendChild(ov);
  if(opts.locked){
    ov.dataset.locked = "1";
    ov.querySelector("#sm-close").remove();
  } else {
    ov.querySelector("#sm-close").addEventListener("click", ()=>ov.remove());
    ov.addEventListener("click",(e)=>{ if(e.target===ov) ov.remove(); });
  }
  return ov;
}

/* ---- Documentos ---- */
async function renderDocumentosTab(id){
  const docs = await DB.byIndex("documentos","processId",id);
  const wrap = document.getElementById("doc-wrap");
  wrap.innerHTML = `<div style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:14px;flex-wrap:wrap;">
      <select id="doc-folder-select">${FOLDERS.map(f=>`<option>${f}</option>`).join("")}</select>
      <label class="btn sm primary" style="cursor:pointer;">+ Adjuntar archivo<input type="file" id="doc-file-input" class="hidden"></label>
    </div>
    <div id="doc-folders"></div>`;
  document.getElementById("doc-file-input").addEventListener("change", async (e)=>{
    const file = e.target.files[0]; if(!file) return;
    const folder = document.getElementById("doc-folder-select").value;
    const path = `${id}/${Date.now()}_${file.name.replace(/[^\w.\-]+/g,"_")}`;
    toast("Subiendo archivo...","ok");
    const { error: upErr } = await sbClient.storage.from(DOCS_BUCKET).upload(path, file);
    if(upErr){ toast("No se pudo subir: "+upErr.message+" (revisa que el bucket 'documentos' exista y que corriste schema_update_1.sql)","err"); return; }
    await DB.add("documentos", { processId:id, nombre:file.name, tipo:file.type, tamano:file.size, carpeta:folder, storage_path:path, subidoEn:new Date().toISOString() });
    await logHistorial(id, `Documento adjuntado: ${file.name} (${folder})`);
    toast("Documento adjuntado","ok");
    await renderDocumentosTab(id);
  });
  const foldersEl = document.getElementById("doc-folders");
  foldersEl.innerHTML = FOLDERS.map(f=>{
    const items = docs.filter(d=>d.carpeta===f);
    return `<div class="doc-folder"><h4>📂 ${f} <span style="color:var(--text-muted);font-weight:600;">(${items.length})</span></h4>
      ${items.length? items.map(d=>`<div class="doc-item">
          <span>${docIcon(d)}</span><div class="fn">${esc(d.nombre)}</div><div class="fsz">${(d.tamano/1024).toFixed(1)} KB</div>
          <button class="btn sm ghost" data-view-doc="${d.id}">👁 Ver</button>
          <button class="btn sm ghost" data-open-doc="${d.id}">Abrir</button>
          <button class="btn sm ghost" data-del-doc="${d.id}">✕</button>
        </div>`).join("") : `<div class="empty-hint" style="text-align:left;padding:6px 2px;">Sin documentos.</div>`}
    </div>`;
  }).join("");
  async function getSignedUrl(d){
    const { data, error } = await sbClient.storage.from(DOCS_BUCKET).createSignedUrl(d.storage_path, 3600);
    if(error){ toast("No se pudo generar el enlace del archivo: "+error.message,"err"); return null; }
    return data.signedUrl;
  }
  foldersEl.querySelectorAll("[data-view-doc]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const d = await DB.get("documentos", Number(btn.dataset.viewDoc));
    const url = await getSignedUrl(d);
    if(url) openDocumentViewer(d, url);
  }));
  foldersEl.querySelectorAll("[data-open-doc]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const d = await DB.get("documentos", Number(btn.dataset.openDoc));
    const url = await getSignedUrl(d);
    if(url) window.open(url, "_blank");
  }));
  foldersEl.querySelectorAll("[data-del-doc]").forEach(btn=> btn.addEventListener("click", async ()=>{
    if(!confirm("¿Eliminar este documento?")) return;
    const d = await DB.get("documentos", Number(btn.dataset.delDoc));
    await sbClient.storage.from(DOCS_BUCKET).remove([d.storage_path]);
    await DB.del("documentos", d.id);
    await logHistorial(id, "Documento eliminado");
    await renderDocumentosTab(id);
  }));
}

function docIcon(d){
  const t=(d.tipo||"").toLowerCase(), n=(d.nombre||"").toLowerCase();
  if(t.includes("pdf")||n.endsWith(".pdf")) return "📕";
  if(t.startsWith("image")) return "🖼️";
  if(t.startsWith("audio")) return "🎵";
  if(t.includes("word")||n.endsWith(".doc")||n.endsWith(".docx")) return "📘";
  if(t.includes("sheet")||t.includes("excel")||n.endsWith(".xls")||n.endsWith(".xlsx")) return "📗";
  return "📄";
}

/* ---- Visor interno de documentos ---- */
const docViewerOverlay = document.getElementById("doc-viewer-overlay");
function closeDocViewer(){ docViewerOverlay.classList.remove("open"); document.getElementById("doc-viewer-body").innerHTML=""; }
docViewerOverlay.addEventListener("click",(e)=>{ if(e.target===docViewerOverlay) closeDocViewer(); });
document.getElementById("doc-viewer-close").addEventListener("click", closeDocViewer);

async function openDocumentViewer(d, url){
  document.getElementById("doc-viewer-title").textContent = d.nombre;
  const dl = document.getElementById("doc-viewer-download");
  dl.href = url; dl.download = d.nombre;
  const body = document.getElementById("doc-viewer-body");
  const t = (d.tipo||"").toLowerCase(), n=(d.nombre||"").toLowerCase();
  if(t.includes("pdf") || n.endsWith(".pdf")){
    body.innerHTML = `<iframe src="${url}" style="width:100%;height:100%;border:none;background:#fff;"></iframe>`;
  } else if(t.startsWith("image")){
    body.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;overflow:auto;background:var(--surface-2);"><img src="${url}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:8px;"></div>`;
  } else if(t.startsWith("audio")){
    body.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;flex-direction:column;gap:14px;"><div style="font-size:44px;">🎵</div><audio controls src="${url}" style="width:80%;max-width:480px;"></audio></div>`;
  } else if(t.startsWith("video")){
    body.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;background:#000;"><video controls src="${url}" style="max-width:100%;max-height:100%;"></video></div>`;
  } else if(t==="text/plain" || n.endsWith(".txt") || n.endsWith(".csv") || n.endsWith(".md")){
    try{
      const text = await fetch(url).then(r=>r.text());
      body.innerHTML = `<pre style="padding:20px;white-space:pre-wrap;font-family:var(--font-mono);font-size:12.5px;height:100%;overflow:auto;margin:0;">${esc(text)}</pre>`;
    }catch(err){
      body.innerHTML = docPreviewUnavailable(d);
      const openBtn = document.getElementById("doc-preview-open-tab");
      if(openBtn) openBtn.addEventListener("click", ()=> window.open(url,"_blank"));
    }
  } else {
    body.innerHTML = docPreviewUnavailable(d);
    const openBtn = document.getElementById("doc-preview-open-tab");
    if(openBtn) openBtn.addEventListener("click", ()=> window.open(url,"_blank"));
  }
  docViewerOverlay.classList.add("open");
}
function docPreviewUnavailable(d){
  return `<div style="display:flex;align-items:center;justify-content:center;height:100%;flex-direction:column;gap:12px;text-align:center;padding:20px;">
    <div style="font-size:44px;">${docIcon(d)}</div>
    <div style="font-weight:700;font-size:14px;">${esc(d.nombre)}</div>
    <div style="font-size:12.5px;color:var(--text-muted);max-width:340px;">La vista previa dentro de la app no está disponible para este tipo de archivo (los navegadores no pueden renderizar Word/Excel sin conexión). Ábrelo en una pestaña nueva o descárgalo para verlo con el programa correspondiente.</div>
    <div style="display:flex;gap:8px;">
      <button class="btn sm" id="doc-preview-open-tab">Abrir en pestaña nueva</button>
    </div>
  </div>`;
}

/* ============================================================
   TAREAS PENDIENTES (vista global, todos los procesos)
   ============================================================ */
const globalTasksOverlay = document.getElementById("global-tasks-overlay");
function closeGlobalTasks(){ globalTasksOverlay.classList.remove("open"); }
document.getElementById("global-tasks-close").addEventListener("click", closeGlobalTasks);
globalTasksOverlay.addEventListener("click",(e)=>{ if(e.target===globalTasksOverlay) closeGlobalTasks(); });
document.getElementById("btn-global-tasks").addEventListener("click", openGlobalTasksModal);

async function updateGlobalTasksBadge(){
  const all = await DB.all("tareas");
  const pendientes = all.filter(t=>!t.hecha).length;
  const badge = document.getElementById("global-tasks-count");
  if(badge) badge.textContent = pendientes;
}

async function openGlobalTasksModal(){
  await renderGlobalTasksBody();
  globalTasksOverlay.classList.add("open");
}

async function renderGlobalTasksBody(){
  const body = document.getElementById("global-tasks-body");
  const all = await DB.all("tareas");
  const pendientes = all.filter(t=>!t.hecha);
  await updateGlobalTasksBadge();
  if(!pendientes.length){
    body.innerHTML = `<div class="empty-hint">🎉 No hay tareas pendientes en ningún proceso.</div>`;
    return;
  }
  const grupos = {};
  pendientes.forEach(t=>{ (grupos[t.processId]=grupos[t.processId]||[]).push(t); });
  const processIds = Object.keys(grupos).map(Number).sort((a,b)=>{
    const pa = STATE.processes.find(x=>x.id===a), pb = STATE.processes.find(x=>x.id===b);
    return (pa&&pa.radicado||"").localeCompare(pb&&pb.radicado||"");
  });
  body.innerHTML = processIds.map(pid=>{
    const p = STATE.processes.find(x=>x.id===pid);
    const tareas = grupos[pid].sort((a,b)=>(b.creadoEn||"").localeCompare(a.creadoEn||""));
    return `<div class="gtask-group">
      <div class="gtask-group-head" data-open-proc="${pid}">
        <span class="rad">${esc(p?p.radicado:"(proceso eliminado)")}</span>
        <span class="inv">${esc(p?p.investigado||"":"")}</span>
        <span class="n">${tareas.length}</span>
      </div>
      ${tareas.map(t=>`<div class="task-item">
        <input type="checkbox" data-gtoggle-tarea="${t.id}">
        <div class="tt">${esc(t.titulo)}</div>
        <button class="btn sm ghost" data-gdel-tarea="${t.id}" title="Eliminar tarea">✕</button>
      </div>`).join("")}
    </div>`;
  }).join("");
  body.querySelectorAll("[data-open-proc]").forEach(el=> el.addEventListener("click",()=>{
    closeGlobalTasks();
    openProcessModal(Number(el.dataset.openProc));
  }));
  body.querySelectorAll("[data-gtoggle-tarea]").forEach(chk=> chk.addEventListener("change", async ()=>{
    const tid = Number(chk.dataset.gtoggleTarea);
    const t = await DB.get("tareas", tid);
    t.hecha = true;
    await DB.put("tareas", t);
    await logHistorial(t.processId, `Tarea "${t.titulo}" marcada como hecha`);
    toast("Tarea marcada como hecha","ok");
    await renderGlobalTasksBody();
  }));
  body.querySelectorAll("[data-gdel-tarea]").forEach(btn=> btn.addEventListener("click", async ()=>{
    if(!confirm("¿Eliminar esta tarea?")) return;
    const tid = Number(btn.dataset.gdelTarea);
    const t = await DB.get("tareas", tid);
    await DB.del("tareas", tid);
    await logHistorial(t.processId, "Tarea eliminada");
    await renderGlobalTasksBody();
  }));
}

/* ---- Personas ---- */
async function renderPersonasTab(id){
  const personas = await DB.byIndex("personas","processId",id);
  const wrap = document.getElementById("per-wrap");
  wrap.innerHTML = `<div style="display:flex;justify-content:flex-end;margin-bottom:14px;"><button class="btn sm primary" id="btn-add-persona">+ Agregar persona</button></div>
    <div>${personas.length? personas.map(pe=>`<div class="persona-card">
        <div style="display:flex;justify-content:space-between;"><div><div class="role">${esc(pe.rol)}</div><div class="nm">${esc(pe.nombre)}</div></div><button class="btn sm ghost" data-del-per="${pe.id}">✕</button></div>
        <div class="cd">${esc(pe.telefono||"")} ${pe.email?(" · "+esc(pe.email)):""}${pe.documento?(" · CC "+esc(pe.documento)):""}</div>
      </div>`).join("") : `<div class="empty-hint">Sin personas relacionadas.</div>`}</div>`;
  document.getElementById("btn-add-persona").addEventListener("click", ()=>{
    const overlay = smallModal("Agregar persona", `
      <div class="field"><label class="field-label">Rol</label><select id="pe-rol"><option>Investigado</option><option>Quejoso</option><option>Testigo</option><option>Apoderado</option><option>Funcionario</option></select></div>
      <div class="field"><label class="field-label">Nombre completo</label><input type="text" id="pe-nombre"></div>
      <div class="field"><label class="field-label">Documento (CC)</label><input type="text" id="pe-documento"></div>
      <div class="field"><label class="field-label">Teléfono</label><input type="text" id="pe-telefono"></div>
      <div class="field"><label class="field-label">Correo</label><input type="text" id="pe-email"></div>
      <div style="display:flex;justify-content:flex-end;gap:8px;"><button class="btn" id="pe-cancel">Cancelar</button><button class="btn primary" id="pe-save">Guardar</button></div>`);
    overlay.querySelector("#pe-cancel").addEventListener("click", ()=>overlay.remove());
    overlay.querySelector("#pe-save").addEventListener("click", async ()=>{
      const nombre = overlay.querySelector("#pe-nombre").value.trim();
      if(!nombre){ toast("El nombre es obligatorio","err"); return; }
      await DB.add("personas",{ processId:id, rol:overlay.querySelector("#pe-rol").value, nombre,
        documento:overlay.querySelector("#pe-documento").value.trim(), telefono:overlay.querySelector("#pe-telefono").value.trim(), email:overlay.querySelector("#pe-email").value.trim() });
      await logHistorial(id, `Persona agregada: ${nombre}`);
      overlay.remove(); toast("Persona agregada","ok");
      await renderPersonasTab(id);
    });
  });
  wrap.querySelectorAll("[data-del-per]").forEach(btn=> btn.addEventListener("click", async ()=>{ if(!confirm("¿Eliminar esta persona del proceso?")) return; await DB.del("personas", Number(btn.dataset.delPer)); await logHistorial(id, "Persona eliminada"); await renderPersonasTab(id); }));
}

/* ---- Términos ---- */
function renderTerminosTab(p, id){
  const wrap = document.getElementById("term-wrap");
  const terms = p.terminos||[];
  wrap.innerHTML = `
    <div class="card panel" style="margin-bottom:16px;">
      <div class="section-title">Calculadora de términos (días hábiles, festivos colombianos incluidos)</div>
      <div class="grid3">
        <div class="field"><label class="field-label">Plantilla</label><select id="t-plantilla"><option value="">Personalizado</option>${TERM_PLANTILLAS.map(t=>`<option value="${t.dias}" data-nm="${t.nombre}">${t.nombre} (${t.dias}d)</option>`).join("")}</select></div>
        <div class="field"><label class="field-label">Nombre del término</label><input type="text" id="t-nombre" placeholder="Ej: Descargos"></div>
        <div class="field"><label class="field-label">Fecha inicio</label><input type="date" id="t-inicio" value="${todayStr()}"></div>
        <div class="field"><label class="field-label">Días hábiles</label><input type="number" id="t-dias" value="10" min="1"></div>
        <div class="field"><label class="field-label">Vence el</label><input type="text" id="t-resultado" readonly style="font-weight:700;"></div>
        <div class="field" style="display:flex;align-items:flex-end;"><button class="btn primary" id="t-add" style="width:100%;">+ Agregar término</button></div>
      </div>
    </div>
    <div id="term-list">${terms.length? terms.map((t,i)=>{
      const left = businessDaysBetween(new Date(), new Date(t.fechaVence+"T00:00:00"));
      const overdue = !t.cumplido && t.fechaVence < todayStr();
      return `<div class="term-card"><div class="info"><div class="nm">${esc(t.nombre)} ${t.cumplido?'<span class="badge priority-baja">Cumplido</span>':''}</div><div class="dd">Vence ${fmtDate(t.fechaVence)}</div></div>
        <div class="days-left" style="color:${t.cumplido?'var(--success)':overdue?'var(--danger)':(left<=5?'var(--warning)':'var(--text)')}">${t.cumplido?'✓':(overdue? (Math.abs(left)+'d venc.') : (left+'d'))}</div>
        ${!t.cumplido?`<button class="btn sm" data-done="${i}">Marcar cumplido</button>`:""}
        <button class="btn sm ghost" data-remove="${i}">✕</button></div>`;
    }).join("") : `<div class="empty-hint">Aún no hay términos configurados para este proceso.</div>`}</div>`;

  function recalc(){
    const dias = Number(document.getElementById("t-dias").value||0);
    const start = document.getElementById("t-inicio").value;
    if(!start || !dias){ document.getElementById("t-resultado").value=""; return; }
    const due = addBusinessDays(new Date(start+"T00:00:00"), dias);
    document.getElementById("t-resultado").value = fmtDate(ymd(due));
  }
  document.getElementById("t-dias").addEventListener("input", recalc);
  document.getElementById("t-inicio").addEventListener("input", recalc);
  document.getElementById("t-plantilla").addEventListener("change",(e)=>{
    const opt = e.target.selectedOptions[0];
    if(opt.value){ document.getElementById("t-dias").value = opt.value; document.getElementById("t-nombre").value = opt.dataset.nm; }
    recalc();
  });
  recalc();
  document.getElementById("t-add").addEventListener("click", async ()=>{
    const nombre = document.getElementById("t-nombre").value.trim() || "Término";
    const dias = Number(document.getElementById("t-dias").value||0);
    const start = document.getElementById("t-inicio").value;
    if(!start || !dias){ toast("Completa fecha de inicio y días","err"); return; }
    const due = ymd(addBusinessDays(new Date(start+"T00:00:00"), dias));
    await saveTerminos(ts=>{ ts.push({nombre, fechaInicio:start, dias, fechaVence:due, cumplido:false}); },
      `Término agregado: ${nombre} (vence ${fmtDate(due)})`);
    toast("Término agregado","ok");
  });
  // Lee la lista actual del servidor, aplica el cambio y guarda solo los términos,
  // para no borrar lo que otro usuario (o el servidor de alertas) haya escrito.
  async function saveTerminos(change, histMsg){
    const actual = await DB.get("processes", id);
    if(!actual) throw new Error("Ese proceso ya no existe o no tienes acceso.");
    const ts = [...(actual.terminos||[])];
    change(ts);
    await DB.patch("processes", id, { terminos:ts, actualizadoEn:new Date().toISOString() });
    await logHistorial(id, histMsg);
    await refreshAll();
    if(document.getElementById("term-wrap")) renderTerminosTab(STATE.processes.find(x=>x.id===id) || p, id);
  }
  function locate(ts, t){
    const k = ts.findIndex(x=> x.nombre===t.nombre && x.fechaVence===t.fechaVence && x.fechaInicio===t.fechaInicio && !!x.cumplido===!!t.cumplido);
    if(k<0) throw new Error("Otro usuario cambió este término. Vuelve a abrir el proceso.");
    return k;
  }
  wrap.querySelectorAll("[data-done]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const t = terms[Number(btn.dataset.done)];
    await saveTerminos(ts=>{ const k = locate(ts,t); ts[k] = { ...ts[k], cumplido:true }; }, `Término cumplido: ${t.nombre} (vencía ${fmtDate(t.fechaVence)})`);
  }));
  wrap.querySelectorAll("[data-remove]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const t = terms[Number(btn.dataset.remove)];
    if(!confirm(`¿Eliminar el término "${t.nombre}"?`)) return;
    await saveTerminos(ts=>{ ts.splice(locate(ts,t),1); }, `Término eliminado: ${t.nombre} (vencía ${fmtDate(t.fechaVence)})`);
  }));
}

/* ---- Tareas ---- */
async function renderTareasTab(id){
  const wrap = document.getElementById("tareas-wrap");
  const tareas = (await DB.byIndex("tareas","processId",id)).sort((a,b)=>{
    if(a.hecha!==b.hecha) return a.hecha?1:-1;
    return (b.creadoEn||"").localeCompare(a.creadoEn||"");
  });
  const pendientes = tareas.filter(t=>!t.hecha);
  const hechas = tareas.filter(t=>t.hecha);
  function taskRow(t){
    return `<div class="task-item ${t.hecha?'done':''}">
      <input type="checkbox" data-toggle-tarea="${t.id}" ${t.hecha?"checked":""}>
      <div class="tt">${esc(t.titulo)}</div>
      <button class="btn sm ghost" data-del-tarea="${t.id}" title="Eliminar tarea">✕</button>
    </div>`;
  }
  wrap.innerHTML = `
    <div style="display:flex;gap:8px;margin-bottom:16px;">
      <input type="text" id="tarea-nueva" placeholder="Escribe una nueva tarea y presiona Enter..." style="flex:1;">
      <button class="btn primary" id="btn-add-tarea">+ Agregar tarea</button>
    </div>
    <div class="section-title">Pendientes <span class="cnt">${pendientes.length}</span></div>
    <div id="tareas-pendientes" style="margin-bottom:20px;">${pendientes.length? pendientes.map(taskRow).join("") : `<div class="empty-hint">Sin tareas pendientes.</div>`}</div>
    ${hechas.length? `<div class="section-title">Hechas <span class="cnt">${hechas.length}</span></div>
    <div id="tareas-hechas">${hechas.map(taskRow).join("")}</div>` : ""}`;

  async function addTarea(){
    const input = document.getElementById("tarea-nueva");
    const titulo = input.value.trim();
    if(!titulo){ toast("Escribe el texto de la tarea","err"); return; }
    await DB.add("tareas", { processId:id, titulo, hecha:false, creadoEn:new Date().toISOString() });
    await logHistorial(id, `Tarea agregada: ${titulo}`);
    await renderTareasTab(id);
  }
  document.getElementById("btn-add-tarea").addEventListener("click", addTarea);
  document.getElementById("tarea-nueva").addEventListener("keydown",(e)=>{ if(e.key==="Enter"){ e.preventDefault(); addTarea(); } });

  wrap.querySelectorAll("[data-toggle-tarea]").forEach(chk=> chk.addEventListener("change", async ()=>{
    const tid = Number(chk.dataset.toggleTarea);
    const t = await DB.get("tareas", tid);
    t.hecha = chk.checked;
    await DB.put("tareas", t);
    await logHistorial(id, `Tarea "${t.titulo}" marcada como ${t.hecha?"hecha":"pendiente"}`);
    await renderTareasTab(id);
  }));
  wrap.querySelectorAll("[data-del-tarea]").forEach(btn=> btn.addEventListener("click", async ()=>{
    if(!confirm("¿Eliminar esta tarea?")) return;
    const tid = Number(btn.dataset.delTarea);
    await DB.del("tareas", tid);
    await logHistorial(id, "Tarea eliminada");
    await renderTareasTab(id);
  }));
}

/* ---- Notas (markdown ligero) ---- */
function mdToHtml(md){
  return esc(md)
    .replace(/^### (.*)$/gm,"<h4>$1</h4>").replace(/^## (.*)$/gm,"<h3>$1</h3>").replace(/^# (.*)$/gm,"<h2>$1</h2>")
    .replace(/\*\*(.+?)\*\*/g,"<b>$1</b>").replace(/\*(.+?)\*/g,"<i>$1</i>")
    .replace(/`([^`]+)`/g,"<code>$1</code>")
    .replace(/^- \[ \] (.*)$/gm,"<div>☐ $1</div>").replace(/^- \[x\] (.*)$/gm,"<div>☑ $1</div>")
    .replace(/^- (.*)$/gm,"<div>• $1</div>")
    .replace(/\n/g,"<br>");
}
async function renderNotasTab(id){
  const wrap = document.getElementById("notas-wrap");
  const notas = (await DB.byIndex("notas_items","processId",id)).sort((a,b)=> b.fecha.localeCompare(a.fecha));
  wrap.innerHTML = `
    <div class="card panel" style="margin-bottom:16px;">
      <div class="toolbar"><div class="section-title" style="margin:0;">Nueva nota</div><div class="flexgrow"></div><span style="font-size:11.5px;color:var(--text-muted);">Soporta **negrita**, *cursiva*, \`código\`, listas y checklists \`- [ ]\`</span></div>
      <textarea class="notes-area" id="notas-area" placeholder="Escribe una nueva nota del expediente..." style="min-height:110px;"></textarea>
      <div style="display:flex;justify-content:flex-end;margin-top:10px;"><button class="btn primary" id="notas-save">+ Añadir nota</button></div>
    </div>
    <div id="notas-list">${notas.length? notas.map(n=>`
      <div class="card panel" style="margin-bottom:12px;" data-nota-card="${n.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span style="font-size:11.5px;color:var(--text-muted);font-weight:700;">${new Date(n.fecha).toLocaleString("es-CO")}${n.editadoEn?` <span style="font-style:italic;">(editada)</span>`:""}</span>
          <div style="display:flex;gap:4px;">
            <button class="btn sm ghost" data-edit-nota="${n.id}" title="Editar nota">✎ Editar</button>
            <button class="btn sm ghost" data-del-nota="${n.id}" title="Eliminar nota">✕</button>
          </div>
        </div>
        <div class="nota-view" style="font-size:13px;line-height:1.7;">${mdToHtml(n.content)}</div>
      </div>`).join("") : `<div class="empty-hint">Aún no hay notas. Escribe la primera arriba.</div>`}
    </div>`;
  document.getElementById("notas-save").addEventListener("click", async ()=>{
    const content = document.getElementById("notas-area").value.trim();
    if(!content){ toast("Escribe algo antes de guardar la nota","err"); return; }
    await DB.add("notas_items", {processId:id, content, fecha:new Date().toISOString()});
    await logHistorial(id, "Nota agregada");
    toast("Nota agregada","ok");
    await renderNotasTab(id);
  });
  wrap.querySelectorAll("[data-del-nota]").forEach(btn=> btn.addEventListener("click", async ()=>{
    if(!confirm("¿Eliminar esta nota?")) return;
    await DB.del("notas_items", Number(btn.dataset.delNota));
    await logHistorial(id, "Nota eliminada");
    await renderNotasTab(id);
  }));
  wrap.querySelectorAll("[data-edit-nota]").forEach(btn=> btn.addEventListener("click", async ()=>{
    const notaId = Number(btn.dataset.editNota);
    const card = wrap.querySelector(`[data-nota-card="${notaId}"]`);
    const nota = notas.find(n=>n.id===notaId);
    const viewDiv = card.querySelector(".nota-view");
    viewDiv.innerHTML = `
      <textarea class="notes-area" style="min-height:100px;">${esc(nota.content)}</textarea>
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        <button class="btn sm" data-cancel-edit-nota="${notaId}">Cancelar</button>
        <button class="btn sm primary" data-save-edit-nota="${notaId}">Guardar cambios</button>
      </div>`;
    viewDiv.querySelector(`[data-cancel-edit-nota]`).addEventListener("click", ()=> renderNotasTab(id));
    viewDiv.querySelector(`[data-save-edit-nota]`).addEventListener("click", async ()=>{
      const newContent = viewDiv.querySelector("textarea").value.trim();
      if(!newContent){ toast("La nota no puede quedar vacía","err"); return; }
      nota.content = newContent;
      nota.editadoEn = new Date().toISOString();
      await DB.put("notas_items", nota);
      await logHistorial(id, "Nota editada");
      toast("Nota actualizada","ok");
      await renderNotasTab(id);
    });
  }));
}

/* ---- Historial ---- */
async function renderHistorialTab(id){
  const hist = (await DB.byIndex("historial","processId",id)).sort((a,b)=>b.fecha.localeCompare(a.fecha));
  document.getElementById("hist-wrap").innerHTML = hist.length? hist.map(h=>`
    <div class="hist-row"><div class="when">${new Date(h.fecha).toLocaleString("es-CO")}</div><div>${esc(h.cambio)} <span style="color:var(--text-muted);">— ${esc(h.usuario)}</span></div></div>`).join("")
    : `<div class="empty-hint">Sin historial todavía.</div>`;
}

/* ============================================================
   14b. ALERTAS AUTOMÁTICAS (WhatsApp + notificaciones de la app)
   ------------------------------------------------------------
   Las alertas ya NO dependen de tener esta página abierta: las envía el
   servidor (Edge Function "daily-alerts", programada con pg_cron) una vez
   al día a la hora configurada (hora de Colombia). Aquí solo se configuran
   y se prueban.
   ============================================================ */
const ALERTS_FN = "daily-alerts";

async function callAlertsFn(action){
  const { data, error } = await sbClient.functions.invoke(ALERTS_FN, { body:{ action } });
  if(!error) return { ok:true, data, message:null };
  let msg = error.message || "Error desconocido";
  try{
    const ctx = error.context;
    if(ctx && ctx.status === 404) msg = "La función 'daily-alerts' todavía no está creada en Supabase (Edge Functions).";
    else if(ctx && typeof ctx.json === "function"){
      const j = await ctx.json();
      if(j && (j.error || j.detail || j.message)) msg = j.error || j.detail || j.message;
    }
  }catch(e){}
  return { ok:false, data:null, message:msg };
}

async function getWhatsappConfig(){
  const rec = await DB.get("meta","whatsappConfig").catch(()=>null);
  return rec ? rec.value : null;
}

// Estado del último envío automático, para que un fallo del programador no pase inadvertido.
async function alertsStatusHTML(){
  const rec = await DB.get("meta","alertsState").catch(()=>null);
  const st = rec && rec.value;
  const box = (color, html)=> `<div style="padding:9px 12px;border:1px solid ${color};border-radius:10px;font-size:12.5px;line-height:1.5;margin-bottom:14px;">${html}</div>`;
  if(!st || (!st.lastRun && !st.lastAttempt)) return box("var(--danger)", "⚠️ <b>El envío automático todavía no se ha ejecutado ni una vez.</b> Si ya pasó la hora configurada, revisa el programador en Supabase.");
  const canales = [["WhatsApp",st.whatsapp],["Telegram",st.telegram]].filter(([,c])=>c && c.attempted)
    .map(([n,c])=> c.ok ? `${n} ✓` : `${n} ✗ (${esc(c.detail||"error")})`);
  if(st.push && (st.push.delivered || st.push.failed)) canales.push(`App: ${Number(st.push.delivered)||0} enviadas${st.push.failed?`, ${Number(st.push.failed)} con error`:""}`);
  const atraso = !st.lastRun || businessDaysBetween(new Date(st.lastRun+"T00:00:00"), new Date(todayStr()+"T00:00:00"))>1;
  return box(atraso?"var(--danger)":"var(--border)", `${atraso?"⚠️":"✅"} Última revisión automática completa: <b>${st.lastRun?esc(fmtDate(st.lastRun)):"ninguna"}</b>${canales.length?`<br>Último envío: ${canales.join(" · ")}`:""}`);
}
function runNowSummary(d){
  if(!d.items) return { msg: d.message || "No hay alertas pendientes por enviar", kind:"ok" };
  const canal = (n,c)=> c && c.attempted ? (c.ok ? `${n} ✓` : `${n} ✗${c.detail?" ("+c.detail+")":""}`) : null;
  const partes = [canal("WhatsApp",d.whatsapp), canal("Telegram",d.telegram), d.push ? `notificaciones: ${d.push.delivered} enviadas` : null].filter(Boolean);
  return { msg:`${d.items} alerta(s) — ${partes.join(" · ")}`, kind: d.delivered>0 ? "ok" : "err" };
}

/* ---- Configuración de WhatsApp (solo administrador) ---- */
document.getElementById("btn-whatsapp-config").addEventListener("click", async ()=>{
  const cfg = (await getWhatsappConfig()) || {phone:"", apikey:"", enabled:false, hora:8};
  const hora = Number.isInteger(cfg.hora) ? cfg.hora : 8;
  const horaOpts = Array.from({length:24},(_,h)=>{
    const h12 = h%12===0 ? 12 : h%12;
    return `<option value="${h}" ${h===hora?"selected":""}>${h12}:00 ${h<12?"a. m.":"p. m."}</option>`;
  }).join("");
  const overlay = smallModal("Alertas automáticas", `
    ${await alertsStatusHTML()}
    <div style="font-size:12px;color:var(--text-muted);line-height:1.6;margin-bottom:14px;">
      Cada día, a la hora que elijas (hora de Colombia), el servidor envía <b>un WhatsApp</b> con los procesos que vencen
      en <b>7, 3 y 1 día hábil</b>, y el <b>mismo día</b> del vencimiento (o que ya vencieron sin aviso). Funciona aunque nadie tenga la página abierta.
      La misma hora se usa para las notificaciones de la app.<br><br>
      <b>Cómo obtener tu API key de CallMeBot (gratis):</b><br>
      1. Guarda el contacto <b>+34 694 29 84 96</b> en tu WhatsApp.<br>
      2. Desde tu número, envíale: <i>"I allow callmebot to send me messages"</i>.<br>
      3. Te responderá con tu API key — cópiala aquí abajo.
    </div>
    <div class="field"><label class="field-label">Número de WhatsApp que recibe las alertas</label><input type="text" id="wa-phone" value="${esc(cfg.phone)}" placeholder="Ej: 3001234567"></div>
    <div class="field"><label class="field-label">API key de CallMeBot</label><input type="text" id="wa-apikey" value="${esc(cfg.apikey)}" placeholder="Ej: 123456"></div>
    <div class="field"><label class="field-label">Hora de envío diario</label><select id="wa-hora">${horaOpts}</select></div>
    <div class="field" style="display:flex;align-items:center;gap:8px;">
      <input type="checkbox" id="wa-enabled" style="width:auto;" ${cfg.enabled?"checked":""}>
      <label for="wa-enabled" style="font-size:13px;">Activar envío automático por WhatsApp</label>
    </div>
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:6px;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn sm" id="wa-test" title="Guarda y envía un mensaje de prueba desde el servidor">Guardar y enviar prueba</button>
        <button class="btn sm" id="wa-run" title="Revisa los vencimientos ahora mismo, sin esperar la hora programada">Revisar vencimientos ahora</button>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn" id="wa-cancel">Cancelar</button>
        <button class="btn primary" id="wa-save">Guardar</button>
      </div>
    </div>`);

  function readForm(){
    return {
      phone: overlay.querySelector("#wa-phone").value.trim(),
      apikey: overlay.querySelector("#wa-apikey").value.trim(),
      enabled: overlay.querySelector("#wa-enabled").checked,
      hora: Number(overlay.querySelector("#wa-hora").value),
    };
  }
  async function saveForm(){
    const v = readForm();
    if(v.enabled && (!v.phone || !v.apikey)){ toast("Para activar necesitas número y API key","err"); return null; }
    await DB.put("meta", {key:"whatsappConfig", value:v});
    return v;
  }
  overlay.querySelector("#wa-cancel").addEventListener("click", ()=>overlay.remove());
  overlay.querySelector("#wa-save").addEventListener("click", async ()=>{
    try{
      if(await saveForm()){ toast("Configuración guardada","ok"); overlay.remove(); }
    }catch(err){ toast("No se pudo guardar: "+(err.message||err),"err"); }
  });
  overlay.querySelector("#wa-test").addEventListener("click", async ()=>{
    try{
      const v = await saveForm(); if(!v) return;
      if(!v.phone || !v.apikey){ toast("Ingresa el número y la API key primero","err"); return; }
      toast("Enviando prueba desde el servidor...","ok");
      const r = await callAlertsFn("test_whatsapp");
      toast(r.ok ? "Prueba enviada: revisa tu WhatsApp" : "No se pudo enviar: "+r.message, r.ok?"ok":"err");
    }catch(err){ toast("Error: "+(err.message||err),"err"); }
  });
  overlay.querySelector("#wa-run").addEventListener("click", async ()=>{
    try{
      const v = await saveForm(); if(!v) return;
      toast("Revisando vencimientos...","ok");
      const r = await callAlertsFn("run_now");
      if(!r.ok){ toast("No se pudo ejecutar: "+r.message,"err"); return; }
      const res = runNowSummary(r.data||{});
      toast(res.msg, res.kind);
    }catch(err){ toast("Error: "+(err.message||err),"err"); }
  });
});

/* ---- Configuración de Telegram (solo administrador) ---- */
document.getElementById("btn-telegram-config").addEventListener("click", async ()=>{
  const rec = await DB.get("meta","telegramConfig").catch(()=>null);
  const cfg = (rec && rec.value) || {chatId:"", enabled:false, hora:8};
  const overlay = smallModal("Alertas por Telegram", `
    ${await alertsStatusHTML()}
    <div style="font-size:12px;color:var(--text-muted);line-height:1.6;margin-bottom:14px;">
      Cada día, a la hora configurada (hora de Colombia), el bot te escribe los términos que vencen en <b>7, 3 y 1 día hábil</b>,
      el <b>mismo día</b>, y los ya vencidos.<br><br>
      <b>Cómo conectarlo:</b><br>
      1. En Telegram abre <b>@BotFather</b>, envía <i>/newbot</i> y copia el token que te da.<br>
      2. En Supabase → Edge Functions → Secrets crea <b>TELEGRAM_BOT_TOKEN</b> con ese token (el token nunca se guarda en la app) y vuelve a desplegar <b>daily-alerts</b> con la versión nueva.<br>
      3. Escríbele <i>/start</i> a tu bot nuevo. Para saber tu Chat ID, escríbele a <b>@userinfobot</b>.<br>
      4. Pega aquí el Chat ID (para un grupo, añade el bot al grupo y usa el ID negativo del grupo).
    </div>
    <div class="field"><label class="field-label">Chat ID</label><input type="text" id="tg-chat" value="${esc(cfg.chatId)}" placeholder="Ej: 123456789"></div>
    <div style="font-size:11.5px;color:var(--text-muted);margin:-4px 0 12px;">Se envía a la misma hora que WhatsApp y las notificaciones de la app (se cambia en «Alertas WhatsApp»).</div>
    <div class="field" style="display:flex;align-items:center;gap:8px;">
      <input type="checkbox" id="tg-enabled" style="width:auto;" ${cfg.enabled?"checked":""}>
      <label for="tg-enabled" style="font-size:13px;">Activar envío automático por Telegram</label>
    </div>
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:6px;">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn sm" id="tg-test">Guardar y enviar prueba</button>
        <button class="btn sm" id="tg-run" title="Revisa los vencimientos ahora mismo">Revisar vencimientos ahora</button>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn" id="tg-cancel">Cancelar</button>
        <button class="btn primary" id="tg-save">Guardar</button>
      </div>
    </div>`);
  async function saveForm(){
    const v = { chatId:overlay.querySelector("#tg-chat").value.trim(), enabled:overlay.querySelector("#tg-enabled").checked };
    if(v.enabled && !v.chatId){ toast("Para activar necesitas el Chat ID","err"); return null; }
    await DB.put("meta",{key:"telegramConfig", value:v});
    return v;
  }
  overlay.querySelector("#tg-cancel").addEventListener("click", ()=>overlay.remove());
  overlay.querySelector("#tg-save").addEventListener("click", async ()=>{
    try{ if(await saveForm()){ toast("Configuración guardada","ok"); overlay.remove(); } }
    catch(err){ toast("No se pudo guardar: "+(err.message||err),"err"); }
  });
  overlay.querySelector("#tg-test").addEventListener("click", async ()=>{
    try{
      const v = await saveForm(); if(!v) return;
      const r = await callAlertsFn("test_telegram");
      toast(r.ok ? "Prueba enviada: revisa Telegram" : "No se pudo enviar: "+r.message, r.ok?"ok":"err");
    }catch(err){ toast("Error: "+(err.message||err),"err"); }
  });
  overlay.querySelector("#tg-run").addEventListener("click", async ()=>{
    try{
      const v = await saveForm(); if(!v) return;
      const r = await callAlertsFn("run_now");
      if(!r.ok){ toast("No se pudo ejecutar: "+r.message,"err"); return; }
      const res = runNowSummary(r.data||{});
      toast(res.msg, res.kind);
    }catch(err){ toast("Error: "+(err.message||err),"err"); }
  });
});

/* ---- Notificaciones de la app (push) ---- */
function pushSupported(){ return ("serviceWorker" in navigator) && ("PushManager" in window) && ("Notification" in window); }
function urlBase64ToUint8Array(b64){
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g,"+").replace(/_/g,"/"));
  return Uint8Array.from(raw, c=>c.charCodeAt(0));
}
async function getSwReg(){
  const reg = await navigator.serviceWorker.register("sw.js");
  await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_,rej)=> setTimeout(()=> rej(new Error("El servicio de notificaciones no arrancó. Recarga la página e inténtalo de nuevo.")), 8000)),
  ]);
  return reg;
}
async function enablePush(){
  const perm = await Notification.requestPermission();
  if(perm !== "granted"){
    throw new Error(perm==="denied"
      ? "Las notificaciones están bloqueadas en este navegador. Actívalas desde el candado junto a la dirección (Configuración del sitio)."
      : "No se concedió el permiso de notificaciones.");
  }
  await registerPushDevice();
}
// Deja este dispositivo suscrito con las claves actuales y registrado a nombre del usuario en sesión.
async function registerPushDevice(){
  const r = await callAlertsFn("public_key");
  if(!r.ok) throw new Error(r.message);
  const publicKey = r.data && r.data.publicKey;
  if(!publicKey) throw new Error("Falta configurar el secreto VAPID_PUBLIC_KEY en Supabase.");
  const want = urlBase64ToUint8Array(publicKey);
  const reg = await getSwReg();
  let sub = await reg.pushManager.getSubscription();
  if(sub){
    // si las claves del servidor cambiaron, la suscripción vieja ya no sirve
    const cur = sub.options && sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    const same = cur && cur.length===want.length && cur.every((v,i)=>v===want[i]);
    if(!same){ await sub.unsubscribe(); sub = null; }
  }
  if(!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:want });
  const j = sub.toJSON();
  const { error } = await sbClient.rpc("register_push_subscription", {
    p_endpoint:j.endpoint, p_p256dh:j.keys.p256dh, p_auth:j.keys.auth, p_user_agent:(navigator.userAgent||"").slice(0,200),
  });
  if(error) throw new Error("No se pudo registrar este dispositivo: "+error.message);
}
// Al entrar: si este dispositivo ya tenía notificaciones activadas, renueva su registro. Los navegadores
// cambian la suscripción de vez en cuando y sin esto dejaba de recibir avisos aunque dijera "activadas".
async function syncPushSubscription(){
  try{
    if(!pushSupported() || Notification.permission!=="granted") return;
    const reg = await getSwReg();
    if(await reg.pushManager.getSubscription()) await registerPushDevice();
  }catch(err){ console.warn("No se pudo renovar el registro de notificaciones:", err); }
}
async function disablePush(){
  const reg = await getSwReg();
  const sub = await reg.pushManager.getSubscription();
  if(sub){
    const endpoint = sub.endpoint;
    const { error } = await sbClient.from("push_subscriptions").delete().eq("endpoint", endpoint);
    if(error) throw error;
    await sub.unsubscribe();
  }
}

document.getElementById("btn-push-config").addEventListener("click", async ()=>{
  const overlay = smallModal("Notificaciones de la app", `<div id="push-body"></div>`);
  const body = overlay.querySelector("#push-body");

  async function render(){
    if(!pushSupported()){
      body.innerHTML = `<p style="font-size:13px;color:var(--text-2);line-height:1.6;">Este navegador no permite notificaciones.<br><br>
        <b>En iPhone o iPad:</b> abre la app en Safari, toca <b>Compartir → Añadir a pantalla de inicio</b>, y ábrela desde ese ícono. Luego vuelve aquí.</p>`;
      return;
    }
    let subscribed = false;
    try{
      const reg = await getSwReg();
      subscribed = !!(await reg.pushManager.getSubscription());
    }catch(e){}
    const perm = Notification.permission;
    body.innerHTML = `
      <p style="font-size:12.5px;color:var(--text-muted);line-height:1.6;margin-top:0;">
        Recibe un aviso en este dispositivo cuando tengas procesos que vencen en <b>7, 3 y 1 día hábil</b> o el <b>mismo día</b>, a la hora configurada,
        <b>aunque la página esté cerrada</b>. Actívalo en cada dispositivo donde quieras recibirlo.
      </p>
      <div style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;font-size:13px;margin-bottom:14px;">
        Este dispositivo: <b>${subscribed ? "✅ notificaciones activadas" : "⚪ desactivadas"}</b>
        ${perm==="denied" ? `<div style="color:var(--danger);font-size:12px;margin-top:6px;">El navegador las tiene bloqueadas para este sitio. Permítelas desde el candado junto a la dirección.</div>` : ""}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${subscribed
          ? `<button class="btn" id="push-off">Desactivar</button><button class="btn primary" id="push-test">Enviar notificación de prueba</button>`
          : `<button class="btn primary" id="push-on">Activar notificaciones</button>`}
      </div>`;
    const on = body.querySelector("#push-on"), off = body.querySelector("#push-off"), test = body.querySelector("#push-test");
    if(on) on.addEventListener("click", async ()=>{
      on.disabled = true;
      try{ await enablePush(); toast("Notificaciones activadas en este dispositivo","ok"); }
      catch(err){ toast(err.message||String(err),"err"); }
      await render();
    });
    if(off) off.addEventListener("click", async ()=>{
      off.disabled = true;
      try{ await disablePush(); toast("Notificaciones desactivadas","ok"); }
      catch(err){ toast("No se pudo desactivar: "+(err.message||err),"err"); }
      await render();
    });
    if(test) test.addEventListener("click", async ()=>{
      test.disabled = true;
      const r = await callAlertsFn("test_push");
      toast(r.ok && r.data && r.data.ok ? "Prueba enviada: debería aparecer en unos segundos" : "No se pudo enviar la prueba: "+(r.message||"revisa la configuración"), r.ok && r.data && r.data.ok ? "ok":"err");
      test.disabled = false;
    });
  }
  await render();
});

/* ============================================================
   15. EXPORTACIONES (resumen ejecutivo, CSV global)
   ============================================================ */
document.getElementById("btn-export-exec").addEventListener("click", ()=>{
  const ps = STATE.processes;
  const archivados = ps.filter(p=>p.estado==="Archivado").length;
  let txt = `RESUMEN EJECUTIVO — OCID PROCESOS\nGenerado: ${new Date().toLocaleString("es-CO")}\n\n`;
  txt += `Total de procesos: ${ps.length}\nActivos: ${ps.length-archivados}\nArchivados: ${archivados}\n\n`;
  txt += `PROCESOS CON TÉRMINOS VENCIDOS:\n`;
  ps.forEach(p=>{ getOverdueTerms(p).forEach(t=> txt+= ` - ${p.radicado||"(sin radicado)"} | ${t.nombre} | venció ${fmtDate(t.fechaVence)}\n`); });
  txt += `\nPROCESOS POR ESTADO:\n`;
  const byEstado={}; ps.forEach(p=> byEstado[p.estado]=(byEstado[p.estado]||0)+1);
  Object.entries(byEstado).forEach(([k,v])=> txt += ` - ${k}: ${v}\n`);
  downloadBlob(txt,"text/plain;charset=utf-8",`ocid_resumen_${todayStr()}.txt`);
  toast("Resumen ejecutivo descargado","ok");
});

/* ============================================================
   16. INIT
   ============================================================ */
/* ============================================================
   ACCESIBILIDAD: teclado y lectores de pantalla
   La interfaz se dibuja con innerHTML, así que cada elemento nuevo que responde
   al clic se completa aquí en un solo lugar.
   ============================================================ */
const CLICKABLE = ".sb-item,.sb-search,.alert-row[data-open],.alert-row[data-pid],.kcard,.tab,.cal-evt[data-pid],.pal-item,.gtask-group-head,#data-table th,#data-table tbody tr[data-id]";
function markSelectedTab(){ document.querySelectorAll("#modal-tabs .tab").forEach(t=> t.setAttribute("aria-selected", String(t.classList.contains("active")))); }
let labelSeq = 0;
function enhance(root){
  root.querySelectorAll(CLICKABLE).forEach(el=>{
    if(el.hasAttribute("tabindex")) return;
    el.tabIndex = 0;
    if(!/^(TR|TH)$/.test(el.tagName)) el.setAttribute("role", el.classList.contains("tab") ? "tab" : "button");
  });
  root.querySelectorAll("label.field-label:not([for])").forEach(l=>{
    const f = l.parentElement.querySelector("input,select,textarea");
    if(!f || l.contains(f)) return;
    if(!f.id) f.id = "campo-"+(++labelSeq);
    l.htmlFor = f.id;
  });
  const tabs = document.getElementById("modal-tabs");
  if(tabs && !tabs.hasAttribute("role")){ tabs.setAttribute("role","tablist"); markSelectedTab(); }
}
enhance(document);
new MutationObserver(ms=>{ new Set(ms.filter(m=>m.addedNodes.length).map(m=>m.target)).forEach(enhance); }).observe(document.body,{childList:true,subtree:true});

function topOverlay(){
  const open = [...document.querySelectorAll("#modal-overlay.open,#global-tasks-overlay.open,#doc-viewer-overlay.open,.small-modal-overlay,#palette-overlay.open,#login-overlay.open")];
  return open.sort((a,b)=> (Number(getComputedStyle(a).zIndex)||0)-(Number(getComputedStyle(b).zIndex)||0)).pop();
}
document.addEventListener("keydown",(e)=>{
  if((e.key==="Enter"||e.key===" ") && e.target.matches && e.target.matches(CLICKABLE+",#theme-toggle")){ e.preventDefault(); e.target.click(); return; }
  if(e.key!=="Tab") return;
  const ov = topOverlay(); if(!ov) return; // con una ventana abierta, Tab no se sale de ella
  const f = [...ov.querySelectorAll('a[href],button,input,select,textarea,[tabindex="0"]')].filter(x=>!x.disabled && x.offsetParent!==null);
  if(!f.length) return;
  const i = f.indexOf(document.activeElement);
  if(!ov.contains(document.activeElement) || (e.shiftKey && i<=0) || (!e.shiftKey && i===f.length-1)){ e.preventDefault(); f[e.shiftKey?f.length-1:0].focus(); }
});

async function init(){
  // Tema guardado en este navegador (se aplica antes de pedir nada a la base de datos)
  try{
    if(localStorage.getItem("ocid-theme")==="dark"){
      document.documentElement.setAttribute("data-theme","dark");
      document.getElementById("theme-toggle").querySelector(".dot").textContent="☀";
      document.getElementById("theme-toggle").setAttribute("aria-checked","true");
    }
  }catch(e){}
  const { data: { session } } = await sbClient.auth.getSession();
  if(!session){
    showLogin();
    if(/error_code=otp_expired|error=access_denied/.test(location.hash + location.search)){
      toast("El enlace para restablecer la contraseña venció o ya se usó. Pide uno nuevo con '¿Olvidaste tu contraseña?'.","err");
    }
  } else {
    document.getElementById("sb-user-email").textContent = session.user.email;
    await loadMyProfile();
    initDashScope();
    wireRealtimeSync();
    syncPushSubscription();
    if(RECOVERY_MODE) openPasswordDialog({ recovery:true });
    refreshAll(); // si falla (p. ej. sin internet) se avisa, pero el resto de la app sigue arrancando
  }
  // Service worker: necesario para recibir notificaciones aunque la página esté cerrada
  if("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(()=>{});

  sbClient.auth.onAuthStateChange((event)=>{
    if(event==="SIGNED_OUT") location.reload();
  });
}
init();

})();
