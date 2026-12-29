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
const CIERRE = "Auto de cierre";
const ESTADOS = ["Indagación previa","Investigación disciplinaria",CIERRE,"Pliego de cargos","Inhibitorio","Acumulado","Archivado"];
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
  {nombre:"Pruebas", dias:10} // las notificaciones y edictos tienen su propio control (ver 7b-2)
];

let STATE = {
  view:"hoy",
  modo:"etapas",               // cómo se ven los procesos: etapas | lista | responsables
  acts:[], tareas:[],
  asignados:new Set(),         // procesos con al menos un responsable
  verLuego:false,
  processes:[],
  filters:{ estado:new Set(), anio:new Set(), prioridad:new Set(), quick:"__active__" },
  search:"",
  sort:{col:"radicado", dir:1},
  visibleCols:{radicado:1,investigado:1,estado:1,prioridad:1,fechaApertura:1,fechaVencimiento:1},
  calDate:new Date(),
  currentProcessId:null,
  dashScope:"admin",          // "admin" (todos los procesos) | "personal" (solo los asignados a mí)
  myAssignedIds:new Set(),    // ids de procesos asignados al usuario logueado
  me:null, // {id, email, role} del usuario logueado, se llena en loadMyProfile()
};

function toast(msg, kind, action){
  const el=document.createElement("div"); el.className="toast"+(kind?(" "+kind):"");
  el.textContent=msg;
  if(action){
    const b=document.createElement("button"); b.textContent=action.label;
    b.addEventListener("click",()=>{ el.remove(); action.fn(); }); el.appendChild(b);
  }
  document.getElementById("toast-wrap").appendChild(el);
  setTimeout(()=>el.remove(), action?8000:4000);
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
  // Un usuario normal solo recibe sus propias asignaciones; el administrador, las de todos.
  const { data, error } = await sbClient.from("process_assignments").select("process_id,user_id").limit(10000);
  if(error || !data) return;
  STATE.asignados = new Set(data.map(a=>a.process_id));
  data.forEach(a=>{ if(a.user_id===STATE.me.id) STATE.myAssignedIds.add(a.process_id); });
}
async function reloadProcesses(){
  const [ps, acts, tareas] = await Promise.all([DB.all("processes"), DB.all("actuaciones"), DB.all("tareas"), loadMyAssignments()]);
  STATE.processes = ps; STATE.acts = acts; STATE.tareas = tareas;
}

// Procesos que se muestran según el alcance elegido (Todo el equipo / Mis procesos).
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
  wrap.hidden = !isAdmin || STATE.view==="caso" || STATE.view==="informes";
  wrap.querySelectorAll("button").forEach(b=> b.setAttribute("aria-pressed", String(b.dataset.scope === STATE.dashScope)));
}
function initDashScope(){
  const isAdmin = STATE.me && STATE.me.role === "admin";
  let saved = null;
  try{ saved = localStorage.getItem("ocid_dash_scope"); }catch(e){}
  STATE.dashScope = (isAdmin && saved === "personal") ? "personal" : "admin";
  try{ const m = localStorage.getItem("ocid_modo"); if(["etapas","lista","responsables"].includes(m)) STATE.modo = m; }catch(e){}
  const ruta = parseRoute(); go(ruta.view, ruta.id, {fromHistory:true});
  updateScopeToggleUI();
}
document.querySelectorAll("#dash-scope-toggle button").forEach(b=> b.addEventListener("click", ()=>{
  STATE.dashScope = b.dataset.scope;
  try{ localStorage.setItem("ocid_dash_scope", STATE.dashScope); }catch(e){}
  updateScopeToggleUI();
  renderCurrentView();
}));
async function refreshAll(){
  await reloadProcesses();
  STATE.cargado = true;
  renderCurrentView();
}

/* ============================================================
   5. NAVEGACIÓN
   Cada pantalla tiene su dirección (#/hoy, #/proceso/12...), así que los botones
   Atrás y Adelante del navegador y del celular funcionan.
   ============================================================ */
const VIEWS = { hoy:"Hoy", procesos:"Procesos", calendario:"Calendario", informes:"Informes", caso:"Proceso" };
function parseRoute(){
  const m = /^#\/(proceso)\/(\d+)$/.exec(location.hash);
  if(m) return { view:"caso", id:Number(m[2]) };
  const v = location.hash.replace(/^#\//,"");
  return { view: VIEWS[v] && v!=="caso" ? v : "hoy", id:null };
}
function notaSinGuardar(){
  const wrap = document.getElementById("notas-wrap");
  return !!wrap && [...wrap.querySelectorAll("textarea")].some(t=> t.value.trim() !== t.defaultValue.trim());
}
function go(view, id, opts = {}){
  if(STATE.view==="caso" && (view!=="caso" || id!==STATE.currentProcessId) && !opts.force && notaSinGuardar()
     && !confirm("Tienes una nota sin guardar. ¿Salir y perderla?")){
    if(opts.fromHistory) history.pushState(null,"","#/proceso/"+STATE.currentProcessId);
    return;
  }
  const hash = view==="caso" ? "#/proceso/"+id : "#/"+view;
  if(!opts.fromHistory && location.hash!==hash) history.pushState(null,"",hash);
  if(view!=="caso" || id!==STATE.currentProcessId) document.getElementById("view-caso").innerHTML = "";
  STATE.view = view;
  STATE.currentProcessId = view==="caso" ? id : null;
  document.querySelectorAll(".view").forEach(v=> v.classList.toggle("active", v.id==="view-"+view));
  const activo = view==="caso" ? "procesos" : view;
  document.querySelectorAll("[data-view]").forEach(b=>{ if(b.dataset.view===activo) b.setAttribute("aria-current","page"); else b.removeAttribute("aria-current"); });
  document.title = (VIEWS[view]||"")+" | OCID Procesos";
  updateScopeToggleUI();
  renderCurrentView();
  window.scrollTo(0,0);
}
document.querySelectorAll("[data-view]").forEach(b=> b.addEventListener("click",()=> go(b.dataset.view)));
window.addEventListener("popstate",()=>{ if(!STATE.me) return; closeModal(); const r = parseRoute(); go(r.view, r.id, {fromHistory:true}); });

function renderCurrentView(){
  if(!STATE.cargado) return; // aún sin datos: se dibuja al terminar la primera carga
  if(STATE.view==="hoy") renderHoy();
  else if(STATE.view==="procesos") renderProcesos();
  else if(STATE.view==="calendario") renderCalendar();
  else if(STATE.view==="informes") renderStats();
  else if(STATE.view==="caso") renderCaso();
}

/* ---- Menú de la cuenta y tema ---- */
const cuentaBtn = document.getElementById("btn-cuenta"), cuentaMenu = document.getElementById("cuenta-menu");
function toggleCuenta(open){ cuentaMenu.hidden = !open; cuentaBtn.setAttribute("aria-expanded", String(open)); }
cuentaBtn.addEventListener("click",(e)=>{ e.stopPropagation(); toggleCuenta(cuentaMenu.hidden); });
document.addEventListener("click",(e)=>{ if(!cuentaMenu.hidden && !e.target.closest("#theme-toggle")) toggleCuenta(false); });
function setTheme(t){
  document.documentElement.setAttribute("data-theme", t);
  document.getElementById("theme-toggle").setAttribute("aria-checked", String(t==="dark"));
}
document.getElementById("theme-toggle").addEventListener("click",()=>{
  const next = document.documentElement.getAttribute("data-theme")==="dark" ? "light" : "dark";
  setTheme(next);
  try{ localStorage.setItem("ocid-theme", next); }catch(e){} // preferencia de cada navegador
});

/* ============================================================
   6. TÉRMINOS: helpers sobre un proceso
   ============================================================ */
// Con el auto de cierre termina la investigación: su vencimiento se conserva como dato, pero ya no cuenta como plazo.
// Desde ahí el proceso está pendiente de decidir: archivo o pliego de cargos.
function porDefinir(p){ return p.estado===CIERRE; }
function plazoDe(p){ return porDefinir(p) ? "" : p.fechaVencimiento; }
function cierreTxt(p){
  const f = fechaCierre(p); if(!f) return "Cerrado, sin fecha";
  const n = businessDaysBetween(new Date(f+"T00:00:00"), new Date(todayStr()+"T00:00:00"));
  return n>0 ? `Cerrado hace ${n} día${n===1?"":"s"} hábil${n===1?"":"es"}` : "Cerrado hoy";
}
function getAllTerms(p){
  // Combina los términos manuales (pestaña Términos) con la fecha de vencimiento
  // general del proceso, para que ambas disparen alertas, calendario y colores.
  const arr = [...(p.terminos||[])];
  if(plazoDe(p)){
    arr.push({ nombre:"Vencimiento del proceso", fechaVence:plazoDe(p), cumplido: p.estado==="Archivado" });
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
   7. ETAPAS: la ruta de un proceso
   ============================================================ */
const ETAPAS = [
  {estado:"Indagación previa", corto:"Indagación", fecha:"fechaIndagacion"},
  {estado:"Investigación disciplinaria", corto:"Investigación", fecha:"fechaInvestigacion"},
  {estado:CIERRE, corto:"Auto de cierre"}, // su fecha es la de la actuación "Auto de cierre" (ver fechaCierre)
  {estado:"Pliego de cargos", corto:"Pliego de cargos", fecha:"fechaPliego"},
  {estado:"Archivado", corto:"Archivo", fecha:"fechaArchivo"},
];
// La fecha del auto de cierre no tiene columna propia: es una actuación cumplida del expediente con ese título.
function actCierre(id){ return STATE.acts.filter(a=>a.processId===id && a.titulo===CIERRE).sort((a,b)=>(b.fecha||"").localeCompare(a.fecha||""))[0]; }
function fechaCierre(p){ const a = p.id && actCierre(p.id); return (a && a.fecha) || ""; }
function fechaEtapa(p, e){ return e.estado===CIERRE ? fechaCierre(p) : p[e.fecha]; }
async function guardarCierre(id, fecha){
  const a = actCierre(id);
  if(!a) await DB.add("actuaciones", { processId:id, titulo:CIERRE, fecha, hora:"", responsable:"", descripcion:"Cierre de investigación y traslado para alegatos", completado:true });
  else if(a.fecha!==fecha || !a.completado) await DB.patch("actuaciones", a.id, { fecha, completado:true });
}
function etapaIdx(p){ return ETAPAS.findIndex(e=>e.estado===p.estado); }
function etapaLabel(p){ return p.motivoArchivo ? `${p.estado} (${p.motivoArchivo})` : (p.estado||"Sin estado"); }
// Ruta en pequeño: las etapas como flechas, llenas hasta la actual.
function rutaMini(p){
  const i = etapaIdx(p), fin = p.estado==="Archivado";
  return `<span class="ruta ${fin?"fin":""}" aria-hidden="true">${ETAPAS.map((_,k)=>`<i class="${k<i?"on":k===i?"on now":""}"></i>`).join("")}</span>`;
}
function rutaGrande(p){
  const i = etapaIdx(p);
  const dias = (a,b)=> Math.round((new Date(b+"T00:00:00")-new Date(a+"T00:00:00"))/86400000);
  let prev = p.fechaInforme || null, desde = "el informe";
  return `<ol class="ruta-g">${ETAPAS.map((e,k)=>{
    const f = fechaEtapa(p,e), n = f && prev ? dias(prev,f) : null;
    const ref = desde;
    if(f){ prev = f; desde = e.corto.toLowerCase(); }
    const cls = k===i ? "now" : (f || k<i) ? "on" : "";
    const pie = f ? fmtDate(f) : k===i ? "Etapa actual, sin fecha" : k<i ? "Sin fecha" : "Pendiente";
    return `<li class="${cls}" ${k===i?'aria-current="step"':""}><b>${e.corto}</b><span>${pie}</span>${n>0?`<small>${n} día${n===1?"":"s"} desde ${ref}</small>`:""}</li>`;
  }).join("")}</ol>`;
}

/* ---- Cambio de etapa: reglas únicas para el formulario y para "Avanzar etapa" ---- */
function aplicarEtapa(p, updated, isNew){
  const r = { autoArchived:false, terminosCerrados:0 };
  if(updated.estado==="Inhibitorio"){
    updated.estado = "Archivado"; updated.motivoArchivo = "Inhibitorio"; r.autoArchived = true;
  } else if(updated.motivoArchivo && updated.estado!=="Archivado"){
    updated.motivoArchivo = ""; // al reactivar se limpia el motivo del archivo automático
  }
  // Al entrar a una etapa se sella su fecha si aún no la tiene. Las anteriores nunca se borran.
  if(p.estado !== updated.estado || isNew){
    const campo = ESTADO_A_FECHA[updated.estado];
    if(campo && !updated[campo]) updated[campo] = todayStr();
  }
  if(updated.estado==="Archivado" && !updated.fechaArchivo) updated.fechaArchivo = todayStr();
  // Los términos pendientes de la etapa anterior ya no aplican: se cierran para que no sigan saliendo vencidos.
  if(!isNew && p.estado !== updated.estado && Array.isArray(updated.terminos)){
    updated.terminos = updated.terminos.map(t=>{ if(t.cumplido || (t.notif && updated.estado!=="Archivado")) return t; // una notificación abierta sigue viva aunque cambie la etapa
      r.terminosCerrados++; return { ...t, cumplido:true }; });
  }
  return r;
}
function sumarMeses(baseStr, meses){
  const d = new Date((baseStr||todayStr())+"T00:00:00"), dia = d.getDate();
  d.setMonth(d.getMonth()+meses);
  if(d.getDate()!==dia) d.setDate(0); // el mes destino no tiene ese día (30 nov + 3 meses): último día del mes
  return ymd(d);
}
function openAvanzar(id, destino){
  const p = STATE.processes.find(x=>x.id===id); if(!p) return;
  const i = etapaIdx(p), siguiente = destino || (i>=0 && i<ETAPAS.length-1 ? ETAPAS[i+1].estado : ETAPAS[0].estado);
  const abiertos = (p.terminos||[]).filter(t=>!t.cumplido && !t.notif).length, notifs = notifsAbiertas(p);
  const vigente = p.fechaVencimiento && p.fechaVencimiento>=todayStr() ? p.fechaVencimiento : "";
  const ov = smallModal(`${p.radicado}: pasar de etapa`, `
    <p class="ayuda">Ahora está en <b>${esc(etapaLabel(p))}</b>.</p>
    <div class="field"><label class="field-label">Pasa a</label><select id="av-estado">${ESTADOS.filter(e=>e!==p.estado).map(e=>`<option value="${e}" ${e===siguiente?"selected":""}>${e==="Inhibitorio"?"Inhibitorio (se archiva)":e}</option>`).join("")}</select></div>
    <div class="field" id="av-fecha-wrap"><label class="field-label">Fecha del cambio</label><input type="date" id="av-fecha" value="${todayStr()}"></div>
    <div class="field" id="av-vence-wrap"><label class="field-label">Nuevo vencimiento</label>
      <div class="fila"><input type="date" id="av-vence" value="${vigente}"><button type="button" class="btn sm" data-meses="3">+3 meses</button><button type="button" class="btn sm" data-meses="6">+6 meses</button></div>
      <p class="ayuda">Los meses se cuentan desde la fecha del cambio.${p.fechaVencimiento?` El vencimiento actual es ${fmtDate(p.fechaVencimiento)}.`:""} Sin fecha no habrá alertas de este plazo.</p></div>
    <label class="access-row" id="av-notif-wrap"><input type="checkbox" id="av-notif" checked><span>Controlar la notificación de esta decisión: citación, 5 días hábiles y edicto</span></label>
    ${notifs.length?`<p class="aviso" id="av-notif-abierta"></p>`:""}
    <div class="field"><label class="field-label">Nota para el expediente (opcional)</label><textarea id="av-nota" rows="2"></textarea></div>
    ${abiertos?`<p class="aviso">${abiertos===1?"El término pendiente de esta etapa quedará marcado como cumplido.":`Los ${abiertos} términos pendientes de esta etapa quedarán marcados como cumplidos.`}</p>`:""}
    <div class="acciones"><button class="btn" id="av-cancel">Cancelar</button><button class="btn primary" id="av-save">Pasar de etapa</button></div>`);
  const $ = s=> ov.querySelector(s);
  const sync = ()=>{
    const e = $("#av-estado").value, campo = ESTADO_A_FECHA[e==="Inhibitorio"?"Archivado":e];
    $("#av-vence-wrap").hidden = e==="Archivado" || e==="Inhibitorio" || e===CIERRE;
    $("#av-fecha-wrap").hidden = !campo && e!==CIERRE;
    $("#av-notif-wrap").hidden = !DECISION_DE_ETAPA[e];
    if(notifs.length){ const q = notifs.map(t=>decisionDe(t).corto).join(", "), a = e==="Archivado" || e==="Inhibitorio"; $("#av-notif-abierta").textContent = `Hay una notificación sin terminar (${q}). ${a?"Al archivar se cerrará su control.":"Su control seguirá abierto."}`; }
    $("#av-fecha").value = (e===CIERRE ? fechaCierre(p) : campo && p[campo]) || todayStr();
  };
  $("#av-estado").addEventListener("change", sync); sync();
  ov.querySelectorAll("[data-meses]").forEach(b=> b.addEventListener("click",()=>{ $("#av-vence").value = sumarMeses($("#av-fecha").value, Number(b.dataset.meses)); }));
  $("#av-cancel").addEventListener("click",()=>ov.remove());
  $("#av-save").addEventListener("click", async ()=>{
    const btn = $("#av-save"); btn.disabled = true;
    try{
      const actual = await DB.get("processes", id); // versión del servidor: otro usuario pudo cambiarla
      if(!actual) throw new Error("Ese proceso ya no existe o no tienes acceso.");
      if(actual.estado!==p.estado) throw new Error(`Otro usuario ya lo pasó a "${actual.estado}". Cierra esta ventana y revísalo.`);
      const e = $("#av-estado").value, campo = ESTADO_A_FECHA[e==="Inhibitorio"?"Archivado":e];
      const upd = { ...actual, estado:e };
      if(campo) upd[campo] = $("#av-fecha").value || todayStr();
      if(!$("#av-vence-wrap").hidden) upd.fechaVencimiento = $("#av-vence").value;
      const r = aplicarEtapa(actual, upd, false);
      const campos = { estado:upd.estado, motivoArchivo:upd.motivoArchivo, fechaVencimiento:upd.fechaVencimiento, actualizadoEn:new Date().toISOString() };
      if(campo) campos[campo] = upd[campo];
      if(r.terminosCerrados) campos.terminos = upd.terminos;
      const dn = DECISION_DE_ETAPA[e], controlar = dn && $("#av-notif").checked && !(actual.terminos||[]).some(t=>t.notif && !t.cumplido && t.notif.decision===dn.n);
      if(controlar) campos.terminos = [...(upd.terminos||[]), terminoDeNotif({ decision:dn.n, fAuto:upd[dn.fecha], paso:"citar" })];
      Object.keys(campos).forEach(k=> campos[k]===undefined && delete campos[k]);
      await DB.patch("processes", id, campos);
      if(e===CIERRE) await guardarCierre(id, $("#av-fecha").value || todayStr());
      const nota = $("#av-nota").value.trim();
      ov.remove();
      if(nota) await DB.add("notas_items",{ processId:id, content:nota, fecha:new Date().toISOString() });
      await logHistorial(id, `Etapa: ${actual.estado} → ${etapaLabel(upd)}${r.terminosCerrados?` (${r.terminosCerrados} término(s) de la etapa anterior marcados como cumplidos)`:""}${controlar?". Se abrió el control de su notificación":""}`);
      toast(`${p.radicado} pasó a ${etapaLabel(upd)}`,"ok");
      await refreshAll();
    }catch(err){ toast("No se pudo cambiar la etapa: "+(err.message||err),"err"); btn.disabled = false; }
  });
}
function openVencimiento(id){
  const p = STATE.processes.find(x=>x.id===id); if(!p) return;
  const ov = smallModal(`${p.radicado}: vencimiento`, `
    <div class="field"><label class="field-label">El proceso vence el</label>
      <div class="fila"><input type="date" id="ve-fecha" value="${p.fechaVencimiento||""}"><button type="button" class="btn sm" data-meses="3">+3 meses</button><button type="button" class="btn sm" data-meses="6">+6 meses</button></div>
      <p class="ayuda">Los meses se suman ${p.fechaVencimiento?"al vencimiento actual":"desde hoy"}.</p></div>
    <div class="field"><label class="field-label">Motivo (queda en el historial)</label><input type="text" id="ve-motivo" placeholder="Ej: Prórroga"></div>
    <div class="acciones"><button class="btn" id="ve-cancel">Cancelar</button><button class="btn primary" id="ve-save">Guardar fecha</button></div>`);
  ov.querySelectorAll("[data-meses]").forEach(b=> b.addEventListener("click",()=>{ ov.querySelector("#ve-fecha").value = sumarMeses(p.fechaVencimiento, Number(b.dataset.meses)); }));
  ov.querySelector("#ve-cancel").addEventListener("click",()=>ov.remove());
  ov.querySelector("#ve-save").addEventListener("click", async (e)=>{
    const f = ov.querySelector("#ve-fecha").value, motivo = ov.querySelector("#ve-motivo").value.trim();
    e.target.disabled = true;
    try{
      await DB.patch("processes", id, { fechaVencimiento:f, actualizadoEn:new Date().toISOString() });
      await logHistorial(id, `Vencimiento: ${fmtDate(p.fechaVencimiento)} → ${fmtDate(f)}${motivo?`. Motivo: ${motivo}`:""}`);
      ov.remove(); toast("Fecha guardada","ok"); await refreshAll();
    }catch(err){ toast("No se pudo guardar la fecha: "+(err.message||err),"err"); e.target.disabled = false; }
  });
}

/* ============================================================
   7b. PENDIENTES: una sola lista con términos, actuaciones, tareas y vencimientos
   ============================================================ */
const TIPO = { vence:"Vencimiento", termino:"Término", actuacion:"Actuación", tarea:"Tarea" };
function pendientesDe(p){
  const items = [], abierto = p.estado!=="Archivado";
  if(abierto && plazoDe(p)) items.push({ tipo:"vence", p, fecha:plazoDe(p), titulo:"Vence el proceso" });
  if(abierto) (p.terminos||[]).forEach(t=>{ if(!t.cumplido && t.fechaVence) items.push({ tipo:"termino", p, t, fecha:t.fechaVence, titulo:t.nombre }); });
  if(abierto) STATE.acts.forEach(a=>{ if(a.processId===p.id && !a.completado) items.push({ tipo:"actuacion", p, a, fecha:a.fecha, hora:a.hora||"", titulo:a.titulo||a.descripcion||"Actuación" }); });
  STATE.tareas.forEach(t=>{ if(t.processId===p.id && !t.hecha) items.push({ tipo:"tarea", p, tarea:t, fecha:null, titulo:t.titulo }); });
  return items;
}
function ordenar(items){ return items.sort((a,b)=> (a.fecha||"9999").localeCompare(b.fecha||"9999") || (a.hora||"").localeCompare(b.hora||"")); }
function grupoDe(it){
  if(!it.fecha) return "tareas";
  if(it.fecha<todayStr()) return "atrasado";
  if(it.fecha===todayStr()) return "hoy";
  return diasHabilesHasta(it.fecha)<=7 ? "semana" : "luego";
}
function tiempoDe(it){
  if(!it.fecha) return { txt:"", kind:"" };
  if(it.tipo!=="actuacion") return plazoInfo(it.fecha);
  if(it.fecha<todayStr()) return { txt:"Ya pasó, sin marcar", kind:"red" };
  if(it.fecha===todayStr()) return { txt: it.hora ? `Hoy, ${it.hora}` : "Hoy", kind:"red" };
  const n = diasHabilesHasta(it.fecha);
  return { txt: (n===0 ? "Día no hábil" : n===1 ? "En 1 día hábil" : `En ${n} días hábiles`)+(it.hora?`, ${it.hora}`:""), kind: n<=7?"yellow":"" };
}
function fechaBloque(f){
  if(!f) return `<span class="dia sin"></span>`;
  const d = new Date(f+"T00:00:00");
  return `<span class="dia"><b>${d.getDate()}</b>${d.toLocaleDateString("es-CO",{month:"short"}).replace(".","")}</span>`;
}
function itemHTML(it, i, enCaso){
  const nt = it.t && it.t.notif && !it.t.cumplido ? it.t : null, t = nt ? notifInfo(nt) : tiempoDe(it), cierre = {termino:"Cumplido", actuacion:"Hecha", tarea:"Hecha"}[it.tipo];
  const sub = enCaso ? TIPO[it.tipo]+(it.a && it.a.responsable?`, a cargo de ${it.a.responsable}`:"") : `${it.p.radicado||"(sin radicado)"}, ${nt && nt.notif.quien ? `falta ${nt.notif.quien}` : it.p.investigado||"sin investigado"}`;
  return `<li class="item ${t.kind}" data-tipo="${it.tipo}">
    ${fechaBloque(it.fecha)}
    ${enCaso ? `<div class="item-main"><b>${esc(it.titulo)}</b><span>${esc(sub)}</span>${it.a && it.a.descripcion?`<span>${esc(it.a.descripcion)}</span>`:""}</div>`
             : `<button type="button" class="item-main" data-abrir="${it.p.id}"><b>${esc(it.titulo)}</b><span>${esc(sub)}</span></button>`}
    <span class="tiempo">${esc(t.txt)}</span>
    <span class="item-acc">${it.tipo==="vence"
      ? `<button class="btn sm" data-fecha="${i}">Cambiar fecha</button>${enCaso?"":`<button class="btn sm fuerte" data-avanzar="${i}">Avanzar etapa</button>`}`
      : `${nt?`<button class="btn sm fuerte" data-notif-item="${i}">${t.btn}</button>`:`<button class="btn sm fuerte" data-cerrar="${i}">✓ ${cierre}</button>`}${enCaso?`<button class="btn sm ghost" data-borrar="${i}" aria-label="Eliminar ${esc(it.titulo)}">✕</button>`:""}`}</span>
  </li>`;
}
function bindItems(root, items){
  const on = (attr, fn)=> root.querySelectorAll(`[data-${attr}]`).forEach(b=> b.addEventListener("click",()=> fn(items[Number(b.getAttribute("data-"+attr))], b)));
  root.querySelectorAll("[data-abrir]").forEach(b=> b.addEventListener("click",()=> go("caso", Number(b.dataset.abrir))));
  on("avanzar", it=> openAvanzar(it.p.id));
  on("fecha", it=> openVencimiento(it.p.id));
  on("notif-item", it=> openNotifPaso(it.p.id, it.t));
  on("cerrar", async (it,b)=>{
    b.disabled = true;
    try{ await marcarItem(it, true); }catch(err){ b.disabled = false; throw err; }
    toast(`Listo: ${it.titulo}`,"ok",{ label:"Deshacer", fn: async ()=>{ await marcarItem(it, false); await refreshAll(); } });
    await refreshAll();
  });
  on("reabrir", async (it,b)=>{ b.disabled = true; await marcarItem(it, false); await refreshAll(); });
  on("borrar", async (it)=>{
    if(!confirm(`¿Eliminar "${it.titulo}"? Esta acción no se puede deshacer.`)) return;
    if(it.tipo==="termino") await saveTerminos(it.p.id, ts=>{ ts.splice(locateTermino(ts,it.t),1); }, `Término eliminado: ${it.titulo} (vencía ${fmtDate(it.fecha)})`);
    else {
      await DB.del(it.tipo==="tarea"?"tareas":"actuaciones", (it.tarea||it.a).id);
      await logHistorial(it.p.id, `${TIPO[it.tipo]} eliminada: ${it.titulo}`);
    }
    toast("Eliminado","ok"); await refreshAll();
  });
}
function bindDefinir(root){ root.querySelectorAll("[data-definir]").forEach(b=> b.addEventListener("click",()=> openAvanzar(Number(b.dataset.definir), b.dataset.destino))); }
async function marcarItem(it, hecho){
  const id = it.p.id;
  if(it.tipo==="termino"){
    await saveTerminos(id, ts=>{ const k = locateTermino(ts, it.t); ts[k] = { ...ts[k], cumplido:hecho }; it.t = ts[k]; },
      `Término ${hecho?"cumplido":"vuelto a pendiente"}: ${it.titulo} (vence ${fmtDate(it.t.fechaVence)})`);
  } else if(it.tipo==="actuacion"){
    await DB.patch("actuaciones", it.a.id, { completado:hecho });
    await logHistorial(id, `Actuación "${it.titulo}" marcada como ${hecho?"cumplida":"pendiente"}`);
  } else {
    await DB.patch("tareas", it.tarea.id, { hecha:hecho });
    await logHistorial(id, `Tarea "${it.titulo}" marcada como ${hecho?"hecha":"pendiente"}`);
  }
}
// Lee la lista actual del servidor, aplica el cambio y guarda solo los términos,
// para no borrar lo que otro usuario (o el servidor de alertas) haya escrito.
async function saveTerminos(id, change, histMsg){
  const actual = await DB.get("processes", id);
  if(!actual) throw new Error("Ese proceso ya no existe o no tienes acceso.");
  const ts = [...(actual.terminos||[])];
  change(ts);
  await DB.patch("processes", id, { terminos:ts, actualizadoEn:new Date().toISOString() });
  await logHistorial(id, histMsg);
}
function locateTermino(ts, t){
  const k = ts.findIndex(x=> x.nombre===t.nombre && x.fechaVence===t.fechaVence && x.fechaInicio===t.fechaInicio && !!x.cumplido===!!t.cumplido);
  if(k<0) throw new Error("Otro usuario cambió este término. Recarga la página.");
  return k;
}

/* ============================================================
   7b-2. NOTIFICACIONES: citación → entrega → 5 días hábiles → edicto (o defensor)
   Cada una es un término del proceso con datos extra en "notif". Al avanzar cambia su nombre y su fecha,
   así que el calendario y las alertas del servidor la avisan sin cambios en la base de datos.
   Base legal: Ley 1952 de 2019, art. 127 (Ley 2094 de 2021, art. 23) y art. 225 (Ley 2094, art. 39).
   ============================================================ */
const APERTURA = "auto de apertura de investigación disciplinaria", PLIEGO = "pliego de cargos";
// ley: el artículo 127 la menciona entre las que se notifican por edicto.
const DECISIONES = [
  {n:APERTURA, corto:"Apertura de investigación", ley:true}, {n:"auto de vinculación", corto:"Auto de vinculación", ley:true},
  {n:PLIEGO, corto:"Pliego de cargos", ley:true}, {n:"variación del pliego de cargos", corto:"Variación del pliego", ley:true}, {n:"fallo", corto:"Fallo", ley:true},
  {n:"auto de indagación previa", corto:"Indagación previa"}, {n:"otra decisión", corto:"Otra decisión"},
];
const DECISION_DE_ETAPA = { "Investigación disciplinaria":{n:APERTURA, fecha:"fechaInvestigacion"}, "Pliego de cargos":{n:PLIEGO, fecha:"fechaPliego"} };
const DIAS_COMPARECER = 5, DIAS_EDICTO = 3;
const decisionDe = t => DECISIONES.find(d=>d.n===t.notif.decision) || DECISIONES[DECISIONES.length-1];
const esPliego = n => /pliego/.test(n.decision);
const masHabiles = (f,n)=> ymd(addBusinessDays(new Date(f+"T00:00:00"), n));
const esHabil = f => isBusinessDay(new Date(f+"T00:00:00"));
const limiteComparecer = n => masHabiles(n.fEntrega, DIAS_COMPARECER);
// El día en que se fija cuenta como el primero (se fija a las 8:00 a. m. y se desfija a las 6:00 p. m. del tercero).
const finEdicto = f => masHabiles(f, DIAS_EDICTO-1);

// Convierte los datos de la notificación en el término que toca vigilar ahora.
function terminoDeNotif(n){
  const c = (DECISIONES.find(d=>d.n===n.decision)||{}).corto || n.decision;
  const T = (nombre, desde, vence, dias)=>({ nombre:`${nombre}: ${c}`, fechaInicio:desde, dias, fechaVence:vence, cumplido:n.paso==="fin", notif:n });
  if(n.paso==="citar") return T("Enviar citación", n.devuelta||n.fAuto, masHabiles(n.devuelta||n.fAuto,1), 1);
  if(n.paso==="entrega") return T("Confirmar entrega de la citación", n.fCita, masHabiles(n.fCita,3), 3);
  // Vence el día siguiente a los 5 hábiles: ese es el día de fijar, y así la alerta "vence HOY" llega cuando toca actuar.
  if(n.paso==="comparecer") return T(esPliego(n)?"Si no comparece, defensor o edicto":"Fijar edicto si no comparece", n.fEntrega, masHabiles(limiteComparecer(n),1), DIAS_COMPARECER+1);
  if(n.paso==="edicto") return T("Desfijar edicto", n.fFija, n.fDesfija, DIAS_EDICTO);
  if(n.paso==="defensor") return T("Notificar al defensor de oficio", n.fDefensor, masHabiles(n.fDefensor,5), 5);
  return T("Notificación", n.fFin, n.fFin, 0);
}
const FORMAS = { personal:"personalmente", electronica:"por medio electrónico", edicto:"por edicto", defensor:"con el defensor de oficio" };
function notifsAbiertas(p){ return p.estado==="Archivado" ? [] : (p.terminos||[]).filter(t=>t.notif && !t.cumplido); }
// La etapa actual nació con una decisión que se notifica y nadie le está llevando el control.
function sinControl(p){
  const d = DECISION_DE_ETAPA[p.estado];
  return d && !(p.terminos||[]).some(t=>t.notif && t.notif.decision===d.n) ? d : null;
}
const tocaEdicto = t => t.notif.paso==="comparecer" && todayStr() > limiteComparecer(t.notif);
// Qué decir y qué botón mostrar según el paso.
function notifInfo(t){
  const n = t.notif, i = plazoInfo(t.fechaVence);
  if(n.paso==="citar") return { txt:t.fechaVence<todayStr()?"Sin citar todavía":"Falta citar", kind:t.fechaVence<=todayStr()?"red":"yellow", btn:"Registrar citación" };
  if(n.paso==="entrega") return { txt:"Falta la fecha de entrega", kind:t.fechaVence<=todayStr()?"red":"yellow", btn:"Registrar entrega" };
  if(n.paso==="comparecer"){
    if(!tocaEdicto(t)) return { txt:`Puede comparecer hasta el ${fmtDate(limiteComparecer(n))}`, kind:"", btn:"Compareció" };
    const que = esPliego(n) ? "Toca defensor o edicto" : "Toca fijar edicto", at = Math.abs(diasHabilesHasta(t.fechaVence));
    return { txt: t.fechaVence<todayStr() && at ? `${que}, van ${at} día${at===1?"":"s"} de atraso` : que+(t.fechaVence===todayStr()?" hoy":""), kind:"red", btn:esPliego(n)?"Defensor o edicto":"Fijar edicto" };
  }
  if(n.paso==="edicto") return { txt:t.fechaVence>todayStr()?`Fijado hasta el ${fmtDate(n.fDesfija)}`:t.fechaVence===todayStr()?"Se desfija hoy":"Falta registrar la desfijación", kind:t.fechaVence<=todayStr()?"red":"", btn:"Desfijar" };
  if(n.paso==="defensor") return { txt:"Falta notificar al defensor", kind:i.kind, btn:"Registrar avance" };
  return { txt:`Notificada ${FORMAS[n.forma]||""} el ${fmtDate(n.fFin)}`, kind:"", btn:"" };
}
function pistaHTML(t){
  const n = t.notif, orden = ["citar","entrega","comparecer","edicto","fin"], k = n.paso==="defensor" ? 3 : orden.indexOf(n.paso);
  const van = n.fEntrega ? Math.max(0, Math.min(DIAS_COMPARECER, diasHabilesHasta(n.fEntrega)*-1)) : 0;
  const corta = f => f ? new Date(f+"T00:00:00").toLocaleDateString("es-CO",{day:"numeric",month:"short"}).replace(".","") : "";
  const directo = n.paso==="fin" && (n.forma==="personal"||n.forma==="electronica");
  const toca = tocaEdicto(t);
  const celdas = [
    ["Citación", corta(n.fCita), n.fCita],
    ["Entrega", corta(n.fEntrega), n.fEntrega],
    ["5 días", n.fEntrega && !directo ? `<i class="pips" role="img" aria-label="${van} de 5 días hábiles">${[0,1,2,3,4].map(x=>`<u class="${x<van?"on":""}"></u>`).join("")}</i>` : "", n.fEntrega && (k>2 || toca)],
    [n.fDefensor && !n.fFija ? "Defensor" : esPliego(n) && !n.fFija ? "Def. o edicto" : "Edicto", corta(n.fFija||n.fDefensor), n.fFija||n.fDefensor],
    ["Notificada", corta(n.fFin), n.fFin],
  ];
  const ahora = toca ? 3 : k;
  return `<ol class="pista">${celdas.map(([l,v,ok],x)=>`<li class="${x===ahora && n.paso!=="fin" ? "now"+(notifInfo(t).kind==="red"?" red":"") : ok?"on":directo?"no":""}" ${x===ahora?'aria-current="step"':""}><b>${l}</b><span>${v}</span></li>`).join("")}</ol>`;
}
function notifHTML(t, i){
  const f = notifInfo(t), d = decisionDe(t);
  return `<li class="notif ${f.kind}">
    <div class="item-main"><b>${esc(d.corto)}</b><span>Decisión del ${fmtDate(t.notif.fAuto)}${t.notif.quien?`. Falta ${esc(t.notif.quien)}`:""}</span></div>
    ${pistaHTML(t)}
    <span class="tiempo">${esc(f.txt)}</span>
    <span class="item-acc">${t.notif.fFija || tocaEdicto(t)?`<button class="btn sm" data-edicto-doc="${i}">Hacer el edicto</button>`:""}<button class="btn sm ${f.kind==="red"?"primary":"fuerte"}" data-notif="${i}">${f.btn}</button><button class="btn sm ghost" data-notif-quitar="${i}" aria-label="Quitar el control de ${esc(d.corto)}">✕</button></span>
  </li>`;
}
function bindNotifs(root, lista){
  root.querySelectorAll("[data-notif]").forEach(b=> b.addEventListener("click",()=>{ const [p,t] = lista[Number(b.dataset.notif)]; openNotifPaso(p.id, t); }));
  root.querySelectorAll("[data-edicto-doc]").forEach(b=> b.addEventListener("click",()=>{ const [p,t] = lista[Number(b.dataset.edictoDoc)]; documentoEdicto(p.id, t); }));
  root.querySelectorAll("[data-notif-quitar]").forEach(b=> b.addEventListener("click", async ()=>{
    const [p,t] = lista[Number(b.dataset.notifQuitar)];
    if(!confirm(`¿Quitar el control de la notificación "${decisionDe(t).corto}"? Dejará de avisar.`)) return;
    await saveTerminos(p.id, ts=>{ ts.splice(locateTermino(ts,t),1); }, `Control de notificación eliminado: ${decisionDe(t).corto}`);
    toast("Control eliminado","ok"); await refreshAll();
  }));
  root.querySelectorAll("[data-notif-reabrir]").forEach(b=> b.addEventListener("click", async ()=>{ const [p,t] = lista[Number(b.dataset.notifReabrir)]; b.disabled = true; await deshacerNotif(p.id, t); await refreshAll(); }));
  root.querySelectorAll("[data-controlar]").forEach(b=> b.addEventListener("click",()=> openNotifNueva(Number(b.dataset.controlar))));
}
function documentoEdicto(id, t){
  const n = t.notif, fija = n.fFija || (esHabil(todayStr()) ? todayStr() : masHabiles(todayStr(),1));
  openCrearDocumento(id, { tipo:"edicto", fecha:fija, campos:{ ...(decisionDe(t).ley?{providencia:n.decision}:{}), fAuto:n.fAuto, fDesfija:n.fDesfija||finEdicto(fija) } });
}
// Guarda el paso y conserva el estado anterior para poder deshacerlo.
async function guardarNotif(id, t, cambios, msg){
  const { antes, ...base } = t.notif, { notif, _waSent, ...resto } = t;
  const nuevo = terminoDeNotif({ ...base, ...cambios, antes:{ ...resto, notif:base } });
  await saveTerminos(id, ts=>{ ts[locateTermino(ts,t)] = nuevo; }, msg);
  return nuevo;
}
async function deshacerNotif(id, t){
  const { antes, ...n } = t.notif;
  const previo = t.cumplido && n.paso!=="fin" ? { ...t, cumplido:false } // se cerró al archivar
    : antes ? { ...antes } : terminoDeNotif({ ...n, paso:"citar", fFin:null, forma:null });
  await saveTerminos(id, ts=>{ ts[locateTermino(ts,t)] = previo; }, `Notificación (${decisionDe(t).corto}): se deshizo el último paso`);
}

/* ---- Ventana para empezar el control ---- */
function openNotifNueva(id){
  const p = STATE.processes.find(x=>x.id===id); if(!p) return;
  const sug = sinControl(p) || DECISION_DE_ETAPA[p.estado] || {};
  const ov = smallModal(`${p.radicado}: controlar notificación`, `
    <div class="field"><label class="field-label" for="nn-dec">Decisión que se notifica</label><select id="nn-dec">${DECISIONES.map(d=>`<option value="${d.n}" ${d.n===sug.n?"selected":""}>${d.corto}</option>`).join("")}</select><p class="ayuda" id="nn-ley"></p></div>
    <div class="field"><label class="field-label" for="nn-fauto">Fecha de la decisión</label><input type="date" id="nn-fauto" max="${todayStr()}" value="${(sug.fecha && p[sug.fecha])||""}"></div>
    <div class="field"><label class="field-label" for="nn-quien">¿A quién falta notificar? (opcional)</label><input type="text" id="nn-quien" maxlength="120" placeholder="Si son varios investigados, escribe quién falta"></div>
    <div class="field"><label class="field-label" for="nn-paso">¿En qué va?</label><select id="nn-paso">
      <option value="citar">Falta enviar la citación</option><option value="entrega">La citación ya se envió</option><option value="comparecer">La citación ya fue entregada</option>
      <option value="edicto">El edicto ya está fijado</option><option value="fin">Ya quedó notificada</option></select></div>
    <div class="field" id="nn-forma-w"><label class="field-label" for="nn-forma">Cómo se notificó</label><select id="nn-forma">${Object.entries(FORMAS).map(([k,v])=>`<option value="${k}">${v[0].toUpperCase()+v.slice(1)}</option>`).join("")}</select></div>
    <div class="field" id="nn-f-w"><label class="field-label" for="nn-f" id="nn-f-l"></label><input type="date" id="nn-f" max="${todayStr()}"></div>
    <p class="aviso" id="nn-res" aria-live="polite"></p>
    <div class="acciones"><button class="btn" id="nn-cancel">Cancelar</button><button class="btn primary" id="nn-save">Empezar control</button></div>`);
  const $ = s=> ov.querySelector(s);
  const L = { entrega:"Fecha en que se envió", comparecer:"Fecha de entrega", edicto:"Fecha en que se fijó", fin:"Fecha de la notificación" }, K = { entrega:"fCita", comparecer:"fEntrega", edicto:"fFija", fin:"fFin" };
  const armar = ()=>{
    const paso = $("#nn-paso").value, n = { decision:$("#nn-dec").value, fAuto:$("#nn-fauto").value, paso };
    const quien = $("#nn-quien").value.trim(); if(quien) n.quien = quien;
    if(!n.fAuto) return { falta:"Escribe la fecha de la decisión." };
    if(n.fAuto>todayStr()) return { falta:"La fecha de la decisión no puede ser futura." };
    if(paso!=="citar"){
      const f = $("#nn-f").value; if(!f) return { falta:`Escribe la fecha: ${L[paso].toLowerCase()}.` };
      if(f<n.fAuto) return { falta:"Esa fecha es anterior a la decisión." };
      if(f>todayStr()) return { falta:"Esa fecha no puede ser futura." };
      n[K[paso]] = f;
      if(paso==="edicto"){ if(!esHabil(f)) return { falta:"El edicto se fija en un día hábil." }; n.fDesfija = finEdicto(f); }
      if(paso==="fin") n.forma = $("#nn-forma").value;
    }
    return { t:terminoDeNotif(n) };
  };
  const sync = ()=>{
    const paso = $("#nn-paso").value, d = DECISIONES.find(x=>x.n===$("#nn-dec").value);
    $("#nn-ley").textContent = d.ley ? "" : "El artículo 127 no la incluye entre las que se notifican por edicto. Confirma cómo se notifica antes de fijarlo.";
    $("#nn-forma-w").hidden = paso!=="fin"; $("#nn-f-w").hidden = paso==="citar"; $("#nn-f-l").textContent = L[paso]||"";
    const r = armar(); $("#nn-res").textContent = r.falta || proximoTxt(r.t);
  };
  ov.querySelectorAll("select,input").forEach(e=> e.addEventListener("input", sync)); sync();
  $("#nn-cancel").addEventListener("click",()=>ov.remove());
  $("#nn-save").addEventListener("click", async ()=>{
    const r = armar(); if(r.falta){ toast(r.falta,"err"); return; }
    $("#nn-save").disabled = true;
    try{
      await saveTerminos(id, ts=>{ if(ts.some(x=>x.notif && !x.cumplido && x.notif.decision===r.t.notif.decision)) throw new Error("Esa decisión ya tiene un control abierto."); ts.push(r.t); }, `Control de notificación: ${decisionDe(r.t).corto}. ${proximoTxt(r.t)}`);
      ov.remove(); toast("Control de notificación guardado","ok"); await refreshAll();
    }catch(err){ $("#nn-save").disabled = false; toast("No se pudo guardar: "+(err.message||err),"err"); }
  });
}
function proximoTxt(t){
  const n = t.notif;
  return n.paso==="citar" ? "Lo que sigue: enviar la citación."
    : n.paso==="entrega" ? "Lo que sigue: registrar cuándo se entregó. Los 5 días no corren hasta tener esa fecha."
    : n.paso==="comparecer" ? `Puede comparecer hasta el ${fmtDate(limiteComparecer(n))}. Si no lo hace, el ${fmtDate(t.fechaVence)} toca ${esPliego(n)?"designar defensor de oficio o fijar edicto":"fijar edicto"}.`
    : n.paso==="edicto" ? `El edicto se desfija el ${fmtDate(n.fDesfija)}.`
    : n.paso==="defensor" ? "Lo que sigue: notificar al defensor de oficio."
    : `Notificada ${FORMAS[n.forma]} el ${fmtDate(n.fFin)}.`;
}

/* ---- Ventana para registrar lo que pasó ---- */
function openNotifPaso(id, t){
  const p = STATE.processes.find(x=>x.id===id); if(!p) return;
  const n = t.notif, hoy = todayStr(), pl = esPliego(n), lim = n.fEntrega && limiteComparecer(n);
  const previa = n.fFija||n.fDefensor||n.fEntrega||n.fCita||n.fAuto;
  // [clave, texto, etiqueta de la fecha, fecha mínima, cambios(fecha)]
  const personal = ["personal","Se notificó personalmente","Fecha en que se notificó",previa,f=>({paso:"fin",forma:"personal",fFin:f})];
  const electronica = ["electronica","Aceptó y se notificó por medio electrónico","Fecha en que se notificó",previa,f=>({paso:"fin",forma:"electronica",fFin:f})];
  const defensor = ["defensor","No compareció: se pide defensor de oficio","Fecha de la solicitud",n.fDesfija||(lim&&masHabiles(lim,1)),f=>({paso:"defensor",fDefensor:f})];
  const edicto = ["edicto","No compareció: se fija edicto","Fecha en que se fija",lim&&masHabiles(lim,1),f=>({paso:"edicto",fFija:f,fDesfija:finEdicto(f)})];
  const ops = {
    citar:[["cita","Se envió la citación","Fecha de envío",n.devuelta||n.fAuto,f=>({paso:"entrega",fCita:f})], personal, electronica],
    entrega:[["entregada","La citación fue entregada","Fecha de entrega",n.fCita,f=>({paso:"comparecer",fEntrega:f})], ["devuelta","No se pudo entregar: hay que citar de nuevo","Fecha en que se supo",n.fCita,f=>({paso:"citar",fCita:null,fAuto:n.fAuto,devuelta:f})], personal, electronica],
    comparecer: tocaEdicto(t) ? [...(pl?[defensor,edicto]:[edicto]), personal, electronica] : [personal, electronica],
    edicto:[["desfija","Se desfijó el edicto y quedó notificada","Fecha de desfijación",n.fDesfija,f=>({paso:"fin",forma:"edicto",fFin:f})], ...(pl?[["desfija-def","Se desfijó y se pide defensor de oficio","Fecha de la solicitud",n.fDesfija,f=>({paso:"defensor",fDefensor:f})]]:[]), personal],
    defensor:[["def-ok","Se notificó al defensor de oficio","Fecha en que se notificó",n.fDefensor,f=>({paso:"fin",forma:"defensor",fFin:f})], personal],
  }[n.paso] || [];
  const nota = n.paso==="comparecer" && !tocaEdicto(t) ? `Puede comparecer hasta el ${fmtDate(lim)}. Desde el ${fmtDate(t.fechaVence)} podrás registrar ${pl?"el defensor o el edicto":"el edicto"}.`
    : n.paso==="comparecer" && pl ? "Para el pliego de cargos, el artículo 225 ordena designar defensor de oficio cuando nadie se presenta en los 5 días. El artículo 127 también lo menciona entre lo que se notifica por edicto."
    : n.paso==="comparecer" && !decisionDe(t).ley ? "El artículo 127 no incluye esta decisión entre las que se notifican por edicto. Confírmalo antes de fijarlo." : "";
  const ov = smallModal(`${p.radicado}: ${decisionDe(t).corto}`, `
    ${pistaHTML(t)}
    ${nota?`<p class="aviso">${nota}</p>`:""}
    <fieldset class="opciones"><legend class="field-label">¿Qué pasó?</legend>${ops.map((o,i)=>`<label><input type="radio" name="np" value="${i}" ${i?"":"checked"}><span>${o[1]}</span></label>`).join("")}</fieldset>
    <div class="field"><label class="field-label" for="np-f" id="np-l"></label><input type="date" id="np-f" max="${hoy}" value="${n.paso==="edicto"&&n.fDesfija<=hoy?n.fDesfija:hoy}"></div>
    <p class="ayuda" id="np-res" aria-live="polite"></p>
    <div class="acciones">${n.antes?`<button class="btn ghost" id="np-undo" style="margin-right:auto">Deshacer el paso anterior</button>`:""}<button class="btn" id="np-cancel">Cancelar</button><button class="btn primary" id="np-save">Guardar</button></div>`);
  const $ = s=> ov.querySelector(s), op = ()=> ops[Number(ov.querySelector("[name=np]:checked").value)];
  const revisar = ()=>{
    const o = op(), f = $("#np-f").value;
    if(!f) return { falta:"Escribe la fecha." };
    if(f>hoy) return { falta:"La fecha no puede ser futura." };
    if(o[3] && f<o[3]) return { falta:`La fecha no puede ser anterior al ${fmtDate(o[3])}.` };
    if(o[0]==="edicto" && !esHabil(f)) return { falta:"El edicto se fija en un día hábil." };
    return { o, f, cambios:o[4](f) };
  };
  const sync = ()=>{ $("#np-l").textContent = op()[2]; const r = revisar(); $("#np-res").textContent = r.falta || proximoTxt(terminoDeNotif({ ...n, ...r.cambios })); };
  ov.querySelectorAll("input").forEach(e=> e.addEventListener("input", sync)); sync();
  $("#np-cancel").addEventListener("click",()=>ov.remove());
  $("#np-undo")?.addEventListener("click", async (e)=>{ e.target.disabled = true; try{ await deshacerNotif(id, t); ov.remove(); toast("Paso deshecho","ok"); await refreshAll(); }catch(err){ e.target.disabled = false; throw err; } });
  $("#np-save").addEventListener("click", async ()=>{
    const r = revisar(); if(r.falta){ toast(r.falta,"err"); return; }
    $("#np-save").disabled = true;
    try{
      const nuevo = await guardarNotif(id, t, r.cambios, `Notificación (${decisionDe(t).corto}): ${r.o[1]}, ${fmtDate(r.f)}`);
      ov.remove(); await refreshAll();
      if(r.o[0]==="edicto") toast("Edicto registrado. "+proximoTxt(nuevo),"ok",{ label:"Hacer el edicto", fn:()=>{ go("caso", id); documentoEdicto(id, nuevo); } });
      else toast(proximoTxt(nuevo),"ok");
    }catch(err){ $("#np-save").disabled = false; toast("No se pudo guardar: "+(err.message||err),"err"); }
  });
}

/* ============================================================
   7c. HOY
   ============================================================ */
function renderHoy(){
  const ps = scopedProcesses(), el = document.getElementById("hoy-lista");
  const f = new Date().toLocaleDateString("es-CO",{weekday:"long",day:"numeric",month:"long"});
  document.getElementById("hoy-fecha").textContent = f[0].toUpperCase()+f.slice(1);
  const items = ordenar(ps.flatMap(pendientesDe));
  const g = { notif:[], atrasado:[], hoy:[], semana:[], luego:[], tareas:[] };
  // Las notificaciones sin terminar van aparte y de primeras, para que ninguna se pierda entre los demás plazos.
  items.forEach((it,i)=> g[it.t && it.t.notif ? "notif" : grupoDe(it)].push([it,i]));
  const cuenta = (n,uno,varios)=> n ? `${n} ${n===1?uno:varios}` : null;
  const cerrados = ps.filter(porDefinir).sort((a,b)=> fechaCierre(a).localeCompare(fechaCierre(b)));
  const partes = [cuenta(g.notif.length,"notificación pendiente","notificaciones pendientes"), cuenta(g.atrasado.length,"atrasado","atrasados"), cuenta(g.hoy.length,"para hoy","para hoy"), cuenta(g.semana.length,"en los próximos 7 días hábiles","en los próximos 7 días hábiles"), cuenta(cerrados.length,"cerrado por definir","cerrados por definir")].filter(Boolean);
  document.getElementById("hoy-resumen").textContent = partes.length ? `Tienes ${partes.join(", ").replace(/, ([^,]*)$/," y $1")}.` : "No tienes plazos cercanos.";
  document.querySelectorAll("[data-pendientes]").forEach(b=>{ const n = items.filter(it=>["atrasado","hoy"].includes(grupoDe(it))).length; b.textContent = n; b.hidden = !n; });

  const seccion = (k,titulo,ayuda)=> g[k].length ? `<section class="grupo g-${k}"><h2>${titulo} <span class="cnt">${g[k].length}</span></h2>${ayuda?`<p class="ayuda">${ayuda}</p>`:""}<ul class="items">${g[k].map(([it,i])=>itemHTML(it,i)).join("")}</ul></section>` : "";
  const secCerrados = cerrados.length ? `<section class="grupo g-cerrados"><h2>Cerrados, por definir <span class="cnt">${cerrados.length}</span></h2><p class="ayuda">Ya tienen auto de cierre. Falta decidir si se archivan o pasan a pliego de cargos.</p><ul class="items">${cerrados.map(p=>`<li class="item">
    ${fechaBloque(fechaCierre(p))}
    <button type="button" class="item-main" data-abrir="${p.id}"><b>${esc(p.radicado||"(sin radicado)")}</b><span>${esc(p.investigado||"sin investigado")}</span></button>
    <span class="tiempo">${cierreTxt(p)}</span>
    <span class="item-acc"><button class="btn sm" data-definir="${p.id}" data-destino="Archivado">Archivar</button><button class="btn sm" data-definir="${p.id}" data-destino="Pliego de cargos">Pliego de cargos</button></span>
  </li>`).join("")}</ul></section>` : "";
  el.innerHTML = !ps.length
    ? `<div class="vacio"><b>Todavía no hay procesos aquí</b><p>Crea el primero y sus plazos aparecerán en esta lista.</p><button class="btn primary" id="hoy-crear">Nuevo proceso</button></div>`
    : (seccion("notif","Notificaciones pendientes")+seccion("atrasado","Atrasado")+seccion("hoy","Para hoy")+seccion("semana","Próximos 7 días hábiles")+secCerrados+seccion("tareas","Tareas sin fecha")
      + (g.luego.length?`<details class="grupo" ${STATE.verLuego?"open":""} id="hoy-luego"><summary>Más adelante <span class="cnt">${g.luego.length}</span></summary><ul class="items">${g.luego.map(([it,i])=>itemHTML(it,i)).join("")}</ul></details>`:""))
      || `<div class="vacio"><b>Todo al día</b><p>No hay plazos, actuaciones ni tareas pendientes.</p></div>`;
  bindItems(el, items);
  bindDefinir(el);
  document.getElementById("hoy-crear")?.addEventListener("click",()=> openProcessForm(null));
  document.getElementById("hoy-luego")?.addEventListener("toggle",(e)=>{ STATE.verLuego = e.target.open; });

  // Procesos a los que les falta algo para que el sistema pueda avisar o alguien responda por ellos
  const activos = ps.filter(p=>p.estado!=="Archivado"), isAdmin = STATE.me && STATE.me.role==="admin";
  const faltas = [
    ...activos.filter(p=>!p.fechaVencimiento && !porDefinir(p)).map(p=>({p, txt:"Sin fecha de vencimiento: no genera alertas", btn:"Poner fecha", fn:()=>openVencimiento(p.id)})),
    ...(isAdmin ? activos.filter(p=>!STATE.asignados.has(p.id)).map(p=>({p, txt:"Sin responsable asignado", btn:"Asignar", fn:()=>openAsignar(p.id)})) : []),
  ];
  const fe = document.getElementById("hoy-faltas");
  fe.hidden = !faltas.length;
  fe.innerHTML = faltas.length ? `<h2>Les falta un dato <span class="cnt">${faltas.length}</span></h2><ul class="faltas">${faltas.slice(0,8).map((x,i)=>`<li><button type="button" class="item-main" data-abrir="${x.p.id}"><b>${esc(x.p.radicado||"(sin radicado)")}</b><span>${x.txt}</span></button><button class="btn sm" data-falta="${i}">${x.btn}</button></li>`).join("")}</ul>${faltas.length>8?`<p class="ayuda">Y ${faltas.length-8} más.</p>`:""}` : "";
  bindItems(fe, []);
  fe.querySelectorAll("[data-falta]").forEach(b=> b.addEventListener("click", faltas[Number(b.dataset.falta)].fn));

  const ids = new Set(ps.map(p=>p.id));
  sbClient.from("historial").select("*").order("fecha",{ascending:false}).limit(100).then(({data, error})=>{
    if(error) throw error;
    const top = (data||[]).map(h=>fromRow("historial",h)).filter(h=>ids.has(h.processId)).slice(0,6);
    const he = document.getElementById("hoy-cambios");
    he.innerHTML = `<h2>Últimos cambios</h2>`+(top.length ? `<ul class="faltas">${top.map(h=>{ const p = ps.find(x=>x.id===h.processId); return `<li><button type="button" class="item-main" data-abrir="${h.processId}"><b>${esc(p.radicado||"(sin radicado)")}</b><span>${esc(h.cambio)}</span><small>${new Date(h.fecha).toLocaleString("es-CO",{day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})}, ${esc(h.usuario||"")}</small></button></li>`; }).join("")}</ul>` : `<p class="ayuda">Aún no hay cambios registrados.</p>`);
    bindItems(he, []);
  });
}

/* ============================================================
   8. PROCESOS: por etapas, en lista o por responsable
   ============================================================ */
function renderProcesos(){
  const isAdmin = STATE.me && STATE.me.role==="admin";
  if(STATE.modo==="responsables" && !isAdmin) STATE.modo = "etapas";
  document.querySelectorAll("#modo button").forEach(b=>{ b.hidden = b.dataset.modo==="responsables" && !isAdmin; b.setAttribute("aria-pressed", String(b.dataset.modo===STATE.modo)); });
  document.getElementById("proc-etapas").hidden = STATE.modo!=="etapas";
  document.getElementById("proc-lista").hidden = STATE.modo!=="lista";
  document.getElementById("proc-resp").hidden = STATE.modo!=="responsables";
  renderToolbar();
  if(STATE.modo==="etapas") renderEtapas();
  else if(STATE.modo==="lista") renderTable();
  else renderKanban();
}
document.querySelectorAll("#modo button").forEach(b=> b.addEventListener("click",()=>{
  STATE.modo = b.dataset.modo;
  try{ localStorage.setItem("ocid_modo", STATE.modo); }catch(e){}
  renderProcesos();
}));
function cardHTML(p){
  const n = pendientesDe(p).filter(i=>i.tipo!=="vence").length;
  const abierto = p.estado!=="Archivado";
  return `<div class="kc-top"><span class="rad">${esc(p.radicado||"(sin radicado)")}</span>${p.prioridad==="Alta"?prioBadge(p.prioridad):""}</div>
    <div class="who">${esc(p.investigado||"Sin investigado")}</div>
    <div class="kc-pie">${porDefinir(p) ? `<span class="badge due-yellow">Por definir</span><span class="kc-n">${cierreTxt(p)}</span>` : abierto ? (p.fechaVencimiento ? plazoChip(p.fechaVencimiento) : `<span class="badge due-none">Sin vencimiento</span>`) : `<span class="badge due-none">${p.fechaArchivo?"Archivado el "+fmtDate(p.fechaArchivo):"Archivado"}</span>`}${n?`<span class="kc-n">${n} pendiente${n===1?"":"s"}</span>`:""}</div>`;
}
function renderEtapas(){
  const rows = filteredProcesses(true), board = document.getElementById("proc-etapas");
  const porPlazo = (a,b)=> (a.fechaVencimiento||"9999").localeCompare(b.fechaVencimiento||"9999");
  const cols = ETAPAS.map(e=>({ titulo:e.corto, estado:e.estado, items: rows.filter(p=>p.estado===e.estado) }));
  const otros = rows.filter(p=>etapaIdx(p)<0);
  if(otros.length) cols.splice(cols.length-1,0,{ titulo:"Otros estados", estado:null, items:otros });
  board.innerHTML = cols.map((c,k)=>{
    const fin = c.estado==="Archivado";
    const items = fin ? [...c.items].sort((a,b)=>(b.fechaArchivo||"").localeCompare(a.fechaArchivo||"")).slice(0,5) : [...c.items].sort(porPlazo);
    return `<section class="etapa ${fin?"fin":""}" data-etapa="${esc(c.estado||"")}"><h2>${c.titulo}<span class="cnt">${c.items.length}</span></h2>
      ${c.estado===CIERRE && items.length?`<p class="ayuda">Por definir: archivo o pliego de cargos.</p>`:""}
      ${items.map(p=>`<article class="kcard" draggable="true" data-id="${p.id}">${cardHTML(p)}</article>`).join("") || `<p class="ayuda">${fin?"Nada archivado todavía.":"Ningún proceso en esta etapa."}</p>`}
      ${fin && c.items.length>5?`<button class="btn sm" id="ver-archivados">Ver los ${c.items.length} archivados</button>`:""}</section>`;
  }).join("");
  document.getElementById("ver-archivados")?.addEventListener("click",()=>{ STATE.filters.quick="Archivado"; STATE.modo="lista"; renderProcesos(); });
  board.querySelectorAll(".kcard").forEach(c=>{
    const id = Number(c.dataset.id);
    c.addEventListener("click",()=> go("caso", id));
    c.addEventListener("dragstart",(e)=>{ c.classList.add("dragging"); e.dataTransfer.setData("text/plain", String(id)); });
    c.addEventListener("dragend",()=> c.classList.remove("dragging"));
  });
  board.querySelectorAll(".etapa").forEach(col=>{
    if(!col.dataset.etapa) return;
    col.addEventListener("dragover",(e)=>{ e.preventDefault(); col.classList.add("dragover"); });
    col.addEventListener("dragleave",(e)=>{ if(!col.contains(e.relatedTarget)) col.classList.remove("dragover"); });
    col.addEventListener("drop",(e)=>{
      e.preventDefault(); col.classList.remove("dragover");
      const p = STATE.processes.find(x=>x.id===Number(e.dataTransfer.getData("text/plain")));
      if(p && p.estado!==col.dataset.etapa) openAvanzar(p.id, col.dataset.etapa); // confirma fecha y vencimiento antes de mover
    });
  });
}

/* ============================================================
   8b. POR RESPONSABLE (solo administradores)
   ============================================================ */
async function renderKanban(){
  const tb = document.getElementById("kanban-ayuda");
  const board = document.getElementById("kanban-board");
  const isAdmin = STATE.me && STATE.me.role === "admin";

  if(!isAdmin){
    tb.innerHTML = "";
    board.innerHTML = `<div class="empty-hint">El tablero de asignación es solo para administradores. Aquí ves los procesos que te asignaron.</div>`;
    return;
  }

  tb.textContent = 'Arrastra un proceso a una persona para asignárselo; reemplaza a quien lo tenía. En "Sin asignar" queda sin responsable.';
  if(!board.children.length) board.innerHTML = `<div class="empty-hint">Cargando asignaciones...</div>`;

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
    const items = filteredProcesses(true).filter(p=> p.estado!=="Archivado").filter(p=>{
      const assignees = byProcess[p.id] || [];
      if(col.id==="__unassigned__") return assignees.length===0;
      return assignees[0] === col.id; // se muestra en la columna del primer responsable
    });
    const colEl = document.createElement("div");
    colEl.className="kcol"; colEl.dataset.col=col.id;
    colEl.innerHTML = `<div class="kcol-head">${esc(col.label)}${col.role==="admin"?' <span class="badge tag">admin</span>':""}<span class="n">${items.length}</span></div>`;
    items.forEach(p=>{
      const assignees = byProcess[p.id] || [];
      const c = document.createElement("div");
      c.className="kcard"; c.draggable=true; c.dataset.id=p.id;
      c.innerHTML = cardHTML(p)+`<div class="kc-etapa">${rutaMini(p)}${esc(etapaLabel(p))}${assignees.length>1?`, +${assignees.length-1} más`:""}</div>`;
      c.addEventListener("dragstart",()=>{ c.classList.add("dragging"); });
      c.addEventListener("dragend",()=>{ c.classList.remove("dragging"); });
      c.addEventListener("click",(e)=>{ if(!c.classList.contains("dragging")) go("caso", p.id); });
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
function estadoBadge(p){ return `<span class="est">${rutaMini(p)}${esc(etapaLabel(p))}</span>`; }

/* ============================================================
   9. TABLA
   ============================================================ */
const TABLE_COLS = [
  {key:"radicado",lbl:"Radicado"},
  {key:"investigado",lbl:"Investigado"},{key:"estado",lbl:"Estado"},
  {key:"prioridad",lbl:"Prioridad"},
  {key:"fechaApertura",lbl:"Apertura"},{key:"fechaVencimiento",lbl:"Vencimiento"},
];
// sinRapido: el tablero ya separa por etapa, así que ignora el filtro rápido de la lista.
function filteredProcesses(sinRapido){
  const f = STATE.filters;
  let arr = [...scopedProcesses()];
  if(sinRapido){ /* sin filtro rápido */ }
  else if(f.quick==="__active__") arr = arr.filter(p=>p.estado!=="Archivado");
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
    renderProcesos();
  }));
  return wrap;
}
document.addEventListener("click",(e)=>{ if(e.target.closest && e.target.closest(".dd")) return; document.querySelectorAll(".chip-select .dd.open").forEach(d=>d.classList.remove("open")); });

function renderToolbar(){
  const lista = STATE.modo==="lista";
  const tb = document.getElementById("table-toolbar");
  // La barra se reconstruye en cada cambio: se recuerda el cursor del buscador y el menú abierto.
  const act = document.activeElement;
  const caret = (act && act.id==="table-search") ? [act.selectionStart, act.selectionEnd] : null;
  const openIdx = [...tb.querySelectorAll(".dd")].findIndex(d=>d.classList.contains("open"));
  tb.innerHTML = "";
  const searchWrap = document.createElement("input");
  searchWrap.type="text"; searchWrap.id="table-search"; searchWrap.placeholder="Radicado, nombre o palabra"; searchWrap.setAttribute("aria-label","Buscar en procesos");
  searchWrap.value = STATE.search;
  searchWrap.addEventListener("input",(e)=>{ STATE.search=e.target.value; renderProcesos(); });
  tb.appendChild(searchWrap);
  if(lista) tb.appendChild(makeFilterChip("Estado","estado",ESTADOS));
  tb.appendChild(makeFilterChip("Año","anio",uniqYears()));
  tb.appendChild(makeFilterChip("Prioridad","prioridad",["Alta","Media","Baja"]));
  const f = STATE.filters;
  if(lista){
    const qs = document.createElement("select"); qs.className="quick"; qs.id="quick"; qs.setAttribute("aria-label","Qué procesos mostrar");
    qs.innerHTML = [["__active__","Activos"],["__vencidos__","Con algo vencido"],["__vencen7__","Vencen en 7 días hábiles"],[CIERRE,"Cerrados, por definir"],["Archivado","Archivados"],["","Todos"]].map(([v,l])=>`<option value="${v}" ${(f.quick||"")===v?"selected":""}>${l}</option>`).join("");
    qs.addEventListener("change",()=>{ f.quick = qs.value||null; renderProcesos(); document.getElementById("quick").focus(); });
    tb.insertBefore(qs, tb.children[1]);
  }
  const sortSel = document.createElement("select"); sortSel.className="only-mobile"; sortSel.setAttribute("aria-label","Ordenar por");
  sortSel.innerHTML = TABLE_COLS.map(c=>`<option value="${c.key}" ${STATE.sort.col===c.key?"selected":""}>Ordenar: ${c.lbl}</option>`).join("");
  sortSel.addEventListener("change",()=>{ STATE.sort={col:sortSel.value,dir:1}; renderProcesos(); });
  if(lista) tb.appendChild(sortSel);
  const grow = document.createElement("div"); grow.className="flexgrow"; tb.appendChild(grow);
  const colsBtn = document.createElement("div"); colsBtn.className="chip-select cols-chip";
  colsBtn.innerHTML = `<button>Columnas ▾</button><div class="dd">${TABLE_COLS.map(c=>`<label class="dd-item"><input type="checkbox" data-col="${c.key}" ${STATE.visibleCols[c.key]?"checked":""}> ${c.lbl}</label>`).join("")}</div>`;
  colsBtn.querySelector("button").addEventListener("click",(e)=>{e.stopPropagation(); colsBtn.querySelector(".dd").classList.toggle("open");});
  colsBtn.querySelectorAll("input").forEach(inp=> inp.addEventListener("change",()=>{ STATE.visibleCols[inp.dataset.col]=inp.checked; renderProcesos(); }));
  if(lista) tb.appendChild(colsBtn);
  const clearBtn = document.createElement("button"); clearBtn.className="btn sm"; clearBtn.textContent="Limpiar filtros";
  clearBtn.addEventListener("click",()=>{ STATE.filters={estado:new Set(),anio:new Set(),prioridad:new Set(),quick:"__active__"}; STATE.search=""; renderProcesos(); });
  if((lista && f.estado.size)||f.anio.size||f.prioridad.size||STATE.search) tb.appendChild(clearBtn);
  const exportBtn = document.createElement("button"); exportBtn.className="btn sm"; exportBtn.textContent="Exportar Excel (CSV)";
  exportBtn.addEventListener("click", exportTableCSV);
  if(lista) tb.appendChild(exportBtn);
  if(caret){ searchWrap.focus(); searchWrap.setSelectionRange(caret[0], caret[1]); }
  if(openIdx>=0){ const dd = tb.querySelectorAll(".dd")[openIdx]; if(dd) dd.classList.add("open"); }
}
function renderTable(){
  const cols = TABLE_COLS.filter(c=>STATE.visibleCols[c.key]);
  const head = document.getElementById("table-head");
  head.innerHTML = cols.map(c=>`<th data-col="${c.key}" aria-sort="${STATE.sort.col===c.key?(STATE.sort.dir===1?"ascending":"descending"):"none"}">${c.lbl}${STATE.sort.col===c.key?(STATE.sort.dir===1?" ↑":" ↓"):""}</th>`).join("");
  head.querySelectorAll("th").forEach(th=> th.addEventListener("click",()=>{
    const k = th.dataset.col;
    if(STATE.sort.col===k) STATE.sort.dir*=-1; else STATE.sort={col:k,dir:1};
    renderProcesos();
    enhance(head);
    head.querySelector(`th[data-col="${k}"]`)?.focus({preventScroll:true});
  }));
  const rows = filteredProcesses();
  const body = document.getElementById("table-body");
  body.innerHTML = rows.map(p=>`<tr data-id="${p.id}">${cols.map(c=>{
    let v = p[c.key];
    if(c.key==="fechaApertura") v = fmtDate(v);
    else if(c.key==="fechaVencimiento"){
      const urgente = v && p.estado!=="Archivado" && !porDefinir(p) && plazoInfo(v).kind;
      v = `<span class="due-cell">${fmtDate(v)}${urgente?plazoChip(v):""}</span>`;
    }
    else if(c.key==="estado") v = estadoBadge(p);
    else if(c.key==="prioridad") v = prioBadge(v);
    else v = esc(v||"");
    return `<td data-k="${c.key}">${v}</td>`;
  }).join("")}</tr>`).join("") || `<tr><td colspan="${cols.length}" style="text-align:center;color:var(--text-muted);padding:30px;">Ningún proceso coincide. Cambia los filtros o crea uno nuevo.</td></tr>`;
  body.querySelectorAll("tr[data-id]").forEach(tr=> tr.addEventListener("click",()=> go("caso", Number(tr.dataset.id))));
  document.getElementById("lista-n").textContent = rows.length===1 ? "1 proceso" : `${rows.length} procesos`;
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
  const ps = scopedProcesses(), ids = new Set(ps.map(p=>p.id));
  const acts = STATE.acts.filter(a=>ids.has(a.processId));
  const evByDay = {};
  acts.forEach(a=>{ if(!a.fecha) return; const lbl=(a.hora?a.hora+" · ":"")+(a.titulo||a.descripcion||"Actuación"); (evByDay[a.fecha]=evByDay[a.fecha]||[]).push({type:"act",label:lbl, pid:a.processId, ok:a.completado}); });
  ps.forEach(p=> getAllTerms(p).forEach(t=>{ if(!t.cumplido && t.fechaVence){ (evByDay[t.fechaVence]=evByDay[t.fechaVence]||[]).push({type:t.fechaVence<=todayStr()?"due":"soon",label:`${t.nombre} — ${p.radicado||"sin radicado"}`, pid:p.id}); } }));
  const first = new Date(y,m,1); const startWd = first.getDay(); const daysInMonth = new Date(y,m+1,0).getDate();
  const prevDays = new Date(y,m,0).getDate();
  let html = "";
  ["Dom","Lun","Mar","Mié","Jue","Vie","Sáb"].forEach(d2=> html+=`<div class="cal-dow">${d2}</div>`);
  for(let i=0;i<startWd;i++) html += `<div class="cal-cell other"><div class="dnum">${prevDays-startWd+i+1}</div></div>`;
  for(let day=1; day<=daysInMonth; day++){
    const key = ymd(new Date(y,m,day));
    const isToday = key===todayStr();
    const evs = evByDay[key]||[], habil = isBusinessDay(new Date(y,m,day));
    html += `<div class="cal-cell ${isToday?'today':''} ${habil?'':'nohabil'}" data-dia="${key}" title="${habil?"Agregar evento este día":"Día no hábil"}"><div class="dnum">${day}</div>${evs.map(e=>`<div class="cal-evt ${e.type} ${e.ok?"hecho":""}" data-pid="${e.pid}" title="${esc(e.label)}">${esc(e.label)}</div>`).join("")}</div>`;
  }
  const total = startWd+daysInMonth; const rem = (7-(total%7))%7;
  for(let i=1;i<=rem;i++) html += `<div class="cal-cell other"><div class="dnum">${i}</div></div>`;
  const grid = document.getElementById("cal-grid"); grid.innerHTML = html;
  grid.querySelectorAll("[data-dia]").forEach(c=> c.addEventListener("click",()=> openCalendarEventForm(c.dataset.dia)));
  // En el celular las celdas solo muestran marcas; el detalle va en esta lista.
  const mes = ymd(first).slice(0,7);
  const agenda = document.getElementById("cal-agenda");
  agenda.innerHTML = Object.keys(evByDay).filter(k=>k.startsWith(mes)).sort().map(k=> evByDay[k].map(e=>`
    <div class="alert-row" data-pid="${e.pid}"><span class="ag-day">${Number(k.slice(8))}</span><div class="txt"><div class="cal-evt ${e.type}">${esc(e.label)}</div></div></div>`).join("")).join("")
    || `<div class="empty-hint">No hay eventos este mes.</div>`;
  document.getElementById("view-calendario").querySelectorAll("[data-pid]").forEach(el=> el.addEventListener("click",(e)=>{ e.stopPropagation(); go("caso", Number(el.dataset.pid)); }));
}

function openCalendarEventForm(dia){
  if(!STATE.processes.some(p=>p.estado!=="Archivado")){ toast("Primero crea al menos un proceso activo para poder vincular el evento","err"); return; }
  const options = STATE.processes.filter(p=>p.estado!=="Archivado").sort((a,b)=>(a.radicado||"").localeCompare(b.radicado||"")).map(p=>`<option value="${p.id}">${esc(p.radicado||"(sin radicado)")} — ${esc(p.investigado||"")}</option>`).join("");
  const overlay = smallModal("Nuevo evento de calendario", `
    <div class="field"><label class="field-label">Proceso (radicado)</label><select id="ce-proceso">${options}</select></div>
    <div class="field"><label class="field-label">Título del evento</label><input type="text" id="ce-titulo" placeholder="Ej: Audiencia de descargos / Declaración"></div>
    <div class="grid2">
      <div class="field"><label class="field-label">Fecha</label><input type="date" id="ce-fecha" value="${typeof dia==="string"?dia:todayStr()}"></div>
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
document.getElementById("cal-add-event").addEventListener("click", ()=> openCalendarEventForm());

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
  document.getElementById("stat-kpi-row").innerHTML = kpis.map(k=>`<div><dt>${esc(k.lbl)}</dt><dd class="val">${k.val}</dd></div>`).join("");

  document.getElementById("stat-resumen").innerHTML = `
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
    if(docViewerOverlay.classList.contains("open")) return closeDocViewer();
    closeModal();
  }
});
paletteInput.addEventListener("keydown",(e)=>{ if(e.key==="Enter") document.querySelector("#palette-results .pal-item")?.click(); });
paletteInput.addEventListener("input", ()=> renderPaletteResults(paletteInput.value));
function renderPaletteResults(q){
  q = q.toLowerCase();
  const res = STATE.processes.filter(p=> !q || [p.radicado,p.investigado,p.quejoso,p.resumen,p.observaciones].some(v=>(v||"").toLowerCase().includes(q))).slice(0,20);
  const el = document.getElementById("palette-results");
  el.innerHTML = res.length? res.map(p=>`<div class="pal-item" data-id="${p.id}"><div><b>${esc(p.radicado||"(sin radicado)")}</b><span>${esc(p.investigado||"")}</span></div>${estadoBadge(p)}</div>`).join("") : `<div class="empty-hint">Sin coincidencias.</div>`;
  el.querySelectorAll(".pal-item").forEach(it=> it.addEventListener("click",()=>{ closePalette(); go("caso", Number(it.dataset.id)); }));
}

/* ============================================================
   13. PÁGINA DEL PROCESO
   ============================================================ */
const modalOverlay = document.getElementById("modal-overlay");
const modalEl = document.getElementById("process-modal");
let modalReturnFocus = null;
function closeModal(){
  if(!modalOverlay.classList.contains("open")) return;
  modalOverlay.classList.remove("open"); modalEl.innerHTML="";
  if(modalReturnFocus && modalReturnFocus.isConnected) modalReturnFocus.focus({preventScroll:true});
  modalReturnFocus = null;
}
document.getElementById("btn-new-process").addEventListener("click", ()=> openProcessForm(null));

function emptyProcess(){
  return { radicado:"", investigado:"", quejoso:"", quejosoTipo:"Quejoso",
    fechaApertura: todayStr(), fechaVencimiento:"", estado:ESTADOS[0],
    resumen:"", observaciones:"", prioridad:"Media", terminos:[], favorito:false,
    creadoEn:new Date().toISOString(), actualizadoEn:new Date().toISOString() };
}
function openProcessForm(id){
  const p = id ? STATE.processes.find(x=>x.id===id) : emptyProcess();
  if(!p) return;
  modalReturnFocus = document.activeElement;
  modalEl.innerHTML = `<div class="modal-head"><h2>${id?`Editar ${esc(p.radicado||"proceso")}`:"Nuevo proceso"}</h2><button class="btn sm ghost close-x" id="btn-close-modal" aria-label="Cerrar">✕</button></div>
    <div class="modal-body">${resumenFormHTML(p, !id)}</div>`;
  document.getElementById("btn-close-modal").addEventListener("click", closeModal);
  bindResumenForm(p, id);
  modalOverlay.classList.add("open");
  document.getElementById("f-radicado").focus({preventScroll:true});
}

function fieldView(label, value){
  const has = value !== undefined && value !== null && String(value).trim() !== "";
  return `<div class="view-field"><dt>${esc(label)}</dt><dd class="${has?"":"empty"}">${has? esc(value) : "Sin dato"}</dd></div>`;
}
function renderCaso(){
  const id = STATE.currentProcessId, root = document.getElementById("view-caso");
  const p = STATE.processes.find(x=>x.id===id);
  if(!p){ root.innerHTML = `<div class="vacio"><b>No encontramos este proceso</b><p>Fue eliminado o no tienes acceso.</p><button class="btn primary" id="caso-volver">Ver procesos</button></div>`; document.getElementById("caso-volver").addEventListener("click",()=>go("procesos")); return; }
  document.title = `${p.radicado||"Proceso"} | OCID Procesos`;
  const isAdmin = STATE.me && STATE.me.role==="admin";
  if(root.dataset.id!==String(id) || !document.getElementById("caso-cab")){
    root.dataset.id = id;
    root.innerHTML = `
      <button class="volver" id="caso-volver">← Procesos</button>
      <header id="caso-cab"></header>
      <div class="segs" role="group" aria-label="Secciones del proceso"><button data-seg="hacer" aria-pressed="true">Por hacer</button><button data-seg="exp" aria-pressed="false">Expediente</button><button data-seg="hist" aria-pressed="false">Acceso e historial</button></div>
      <div class="caso" id="caso-cuerpo" data-seg="hacer">
        <div class="caso-main">
          <section data-s="hacer" id="caso-notif"></section>
          <section data-s="hacer" id="caso-hacer"></section>
          <section data-s="hacer"><h2>Notas</h2><div id="notas-wrap"></div></section>
          <section data-s="hist"><h2>Historial</h2><div id="hist-wrap"></div></section>
        </div>
        <aside class="caso-lado">
          <section data-s="exp" id="caso-datos"></section>
          <section data-s="exp"><h2>Documentos</h2><div id="doc-wrap"></div></section>
          <section data-s="exp"><h2>Personas</h2><div id="per-wrap"></div></section>
          <section data-s="hist"><h2>Responsables</h2><div id="acceso-wrap"></div></section>
          ${isAdmin?`<section data-s="hist"><button class="btn danger" id="btn-delete-process">Eliminar proceso</button></section>`:""}
        </aside>
      </div>`;
    document.getElementById("caso-volver").addEventListener("click",()=> go("procesos"));
    document.getElementById("btn-delete-process")?.addEventListener("click",()=> deleteProcess(id));
    root.querySelectorAll(".segs button").forEach(b=> b.addEventListener("click",()=>{
      document.getElementById("caso-cuerpo").dataset.seg = b.dataset.seg;
      root.querySelectorAll(".segs button").forEach(x=> x.setAttribute("aria-pressed", String(x===b)));
    }));
  }
  const abierto = p.estado!=="Archivado";
  const plazo = !abierto ? `<p><b>Archivado</b>${p.fechaArchivo?` el ${fmtDate(p.fechaArchivo)}`:""}${p.motivoArchivo?`, por ${esc(p.motivoArchivo.toLowerCase())}`:""}.</p>`
    : porDefinir(p) ? `<p class="plazo yellow"><b>Pendiente de decidir: archivo o pliego de cargos</b><span>${cierreTxt(p)}</span></p>`
    : p.fechaVencimiento ? `<p class="plazo ${plazoInfo(p.fechaVencimiento).kind}"><b>${plazoInfo(p.fechaVencimiento).txt}</b><span>Vence el ${fmtDate(p.fechaVencimiento)}</span></p>`
    : `<p class="plazo yellow"><b>Sin fecha de vencimiento</b><span>No habrá alertas de este plazo</span></p>`;
  document.getElementById("caso-cab").innerHTML = `
    <div class="caso-tit"><div><h1>${esc(p.radicado||"(sin radicado)")}</h1><p>${esc(p.investigado||"Sin investigado")}</p></div>
      <div class="caso-acc"><button class="btn" id="btn-crear-doc">Crear documento</button><button class="btn" id="btn-edit-process">Editar datos</button><button class="btn" id="btn-share-process">Compartir</button></div></div>
    ${etapaIdx(p)<0?`<p class="aviso">Estado actual: ${esc(etapaLabel(p))}.</p>`:""}
    ${rutaGrande(p)}
    <div class="caso-paso">${plazo}<div>${porDefinir(p)?`<button class="btn" data-definir="${id}" data-destino="Archivado">Archivar</button><button class="btn" data-definir="${id}" data-destino="Pliego de cargos">Pliego de cargos</button>`:`${abierto?`<button class="btn" id="caso-fecha">${p.fechaVencimiento?"Cambiar fecha":"Poner fecha"}</button>`:""}<button class="btn primary" id="caso-avanzar">${abierto?"Avanzar etapa":"Reabrir proceso"}</button>`}</div></div>`;
  document.getElementById("btn-crear-doc").addEventListener("click",()=> openCrearDocumento(id));
  document.getElementById("btn-edit-process").addEventListener("click",()=> openProcessForm(id));
  document.getElementById("btn-share-process").addEventListener("click",()=> openShareDialog(id));
  document.getElementById("caso-fecha")?.addEventListener("click",()=> openVencimiento(id));
  document.getElementById("caso-avanzar")?.addEventListener("click",()=> openAvanzar(id));
  bindDefinir(document.getElementById("caso-cab"));
  document.getElementById("caso-datos").innerHTML = `<h2>Datos</h2><dl>
    ${fieldView(p.quejosoTipo==="Informante"?"Informante":"Quejoso", p.quejoso)}
    ${fieldView("Prioridad", p.prioridad)}
    ${fieldView("Informe", p.fechaInforme && fmtDate(p.fechaInforme))}
    ${fieldView("Apertura", p.fechaApertura && fmtDate(p.fechaApertura))}
    <div class="ancho">${fieldView("Resumen", p.resumen)}${fieldView("Observaciones", p.observaciones)}</div></dl>`;
  renderNotifCaso(p, id); renderHacer(p, id);
  if(!notaSinGuardar()) renderNotasTab(id); // si alguien está escribiendo una nota, no se toca
  renderDocumentosTab(id); renderPersonasTab(id); renderAccesoTab(id); renderHistorialTab(id);
}

function renderNotifCaso(p, id){
  const el = document.getElementById("caso-notif"), falta = p.estado!=="Archivado" && sinControl(p);
  const lista = (p.terminos||[]).filter(t=>t.notif).map(t=>[p,t]);
  el.innerHTML = `<div class="sec-cab"><h2>Notificaciones</h2><button class="btn sm" data-controlar="${id}">+ Notificación</button></div>
    ${falta?`<p class="aviso">Falta decir en qué va la notificación: ${esc(DECISIONES.find(d=>d.n===falta.n).corto.toLowerCase())}.</p>`:""}
    ${lista.length?`<ul class="items">${lista.map(([,t],i)=> t.cumplido ? `<li class="notif fin"><div class="item-main"><b>${esc(decisionDe(t).corto)}</b><span>${esc(t.notif.paso==="fin"?notifInfo(t).txt:"Se cerró al archivar, sin terminar")}</span></div>${pistaHTML(t)}${p.estado==="Archivado"?"":`<span class="item-acc"><button class="btn sm ghost" data-notif-reabrir="${i}">Deshacer</button></span>`}</li>` : notifHTML(t,i)).join("")}</ul>`:falta?"":`<p class="ayuda">Ninguna notificación en control.</p>`}`;
  bindNotifs(el, lista);
}

/* ---- Por hacer: tareas, actuaciones y términos del proceso ---- */
function renderHacer(p, id){
  const el = document.getElementById("caso-hacer");
  const prev = document.getElementById("tarea-nueva");
  const texto = prev ? prev.value : "", foco = document.activeElement===prev;
  const items = ordenar([
    ...(p.terminos||[]).filter(t=>!t.notif).map(t=>({ tipo:"termino", p, t, fecha:t.fechaVence, titulo:t.nombre, ok:!!t.cumplido })),
    ...STATE.acts.filter(a=>a.processId===id).map(a=>({ tipo:"actuacion", p, a, fecha:a.fecha, hora:a.hora||"", titulo:a.titulo||a.descripcion||"Actuación", ok:!!a.completado })),
    ...STATE.tareas.filter(t=>t.processId===id).map(t=>({ tipo:"tarea", p, tarea:t, fecha:null, titulo:t.titulo, ok:!!t.hecha })),
  ]);
  const idx = items.map((it,i)=>[it,i]), pend = idx.filter(([it])=>!it.ok), hechos = idx.filter(([it])=>it.ok).reverse();
  const abierto = el.querySelector("details")?.open;
  el.innerHTML = `<div class="sec-cab"><h2>Por hacer <span class="cnt">${pend.length}</span></h2><div><button class="btn sm" id="btn-add-act">+ Actuación</button><button class="btn sm" id="btn-add-term">+ Término</button></div></div>
    <form class="tarea-add" id="tarea-form"><input type="text" id="tarea-nueva" aria-label="Nueva tarea" placeholder="Escribe una tarea y presiona Enter"><button class="btn" id="btn-add-tarea">Agregar</button></form>
    ${pend.length?`<ul class="items">${pend.map(([it,i])=>itemHTML(it,i,true)).join("")}</ul>`:`<p class="ayuda">Nada pendiente en este proceso.</p>`}
    ${hechos.length?`<details ${abierto?"open":""}><summary>Hechos <span class="cnt">${hechos.length}</span></summary><ul class="items hechos">${hechos.map(([it,i])=>`<li class="item">${fechaBloque(it.fecha)}<div class="item-main"><b>${esc(it.titulo)}</b><span>${TIPO[it.tipo]}</span></div><span class="item-acc"><button class="btn sm ghost" data-reabrir="${i}">Volver a pendiente</button><button class="btn sm ghost" data-borrar="${i}" aria-label="Eliminar ${esc(it.titulo)}">✕</button></span></li>`).join("")}</ul></details>`:""}`;
  bindItems(el, items);
  const inp = document.getElementById("tarea-nueva"); inp.value = texto; if(foco) inp.focus({preventScroll:true});
  document.getElementById("btn-add-act").addEventListener("click",()=> openActuacionForm(id));
  document.getElementById("btn-add-term").addEventListener("click",()=> openTerminoForm(id));
  document.getElementById("tarea-form").addEventListener("submit", async (e)=>{
    e.preventDefault();
    const titulo = inp.value.trim(); if(!titulo) return;
    inp.value = "";
    try{ await DB.add("tareas", { processId:id, titulo, hecha:false, creadoEn:new Date().toISOString() }); }
    catch(err){ inp.value = titulo; throw err; }
    await logHistorial(id, `Tarea agregada: ${titulo}`);
    await refreshAll();
  });
}
function openTerminoForm(id){
  const ov = smallModal("Nuevo término", `
    <div class="chips">${TERM_PLANTILLAS.map(t=>`<button type="button" class="btn sm" data-dias="${t.dias}" data-nm="${t.nombre}">${t.nombre}, ${t.dias} días</button>`).join("")}<button type="button" class="btn sm" id="t-notif">Notificación o edicto</button></div>
    <div class="field"><label class="field-label">Nombre</label><input type="text" id="t-nombre" placeholder="Ej: Descargos"></div>
    <div class="grid2"><div class="field"><label class="field-label">Empieza a contar después del</label><input type="date" id="t-inicio" value="${todayStr()}"></div>
    <div class="field"><label class="field-label">Días hábiles</label><input type="number" id="t-dias" value="10" min="1"></div></div>
    <p class="resultado" id="t-resultado" aria-live="polite"></p>
    <p class="ayuda">Se descuentan fines de semana y festivos de Colombia.</p>
    <div class="acciones"><button class="btn" id="t-cancel">Cancelar</button><button class="btn primary" id="t-add">Agregar término</button></div>`);
  const $ = s=> ov.querySelector(s);
  const vence = ()=>{ const d = Number($("#t-dias").value||0), s = $("#t-inicio").value; return s && d>0 ? ymd(addBusinessDays(new Date(s+"T00:00:00"), d)) : null; };
  const recalc = ()=>{ const v = vence(); $("#t-resultado").textContent = v ? `Vence el ${fmtDate(v)}` : "Completa la fecha y los días"; };
  $("#t-dias").addEventListener("input", recalc); $("#t-inicio").addEventListener("input", recalc); recalc();
  ov.querySelectorAll("[data-dias]").forEach(b=> b.addEventListener("click",()=>{ $("#t-dias").value = b.dataset.dias; $("#t-nombre").value = b.dataset.nm; recalc(); }));
  $("#t-cancel").addEventListener("click",()=>ov.remove());
  $("#t-notif").addEventListener("click",()=>{ ov.remove(); openNotifNueva(id); });
  $("#t-add").addEventListener("click", async ()=>{
    const v = vence(), nombre = $("#t-nombre").value.trim() || "Término";
    if(!v){ toast("Completa la fecha de inicio y los días","err"); return; }
    $("#t-add").disabled = true;
    try{
      await saveTerminos(id, ts=>{ ts.push({ nombre, fechaInicio:$("#t-inicio").value, dias:Number($("#t-dias").value), fechaVence:v, cumplido:false }); }, `Término agregado: ${nombre} (vence ${fmtDate(v)})`);
      ov.remove(); toast("Término agregado","ok"); await refreshAll();
    }catch(err){ $("#t-add").disabled = false; throw err; }
  });
}
function openAsignar(id){
  const p = STATE.processes.find(x=>x.id===id);
  const ov = smallModal(`${p?p.radicado:"Proceso"}: responsables`, `<div id="asignar-body"></div>`);
  renderAccesoTab(id, ov.querySelector("#asignar-body"));
}

function resumenFormHTML(p, isNew){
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
          <input type="text" id="f-quejoso" aria-label="Nombre del quejoso o informante" value="${esc(p.quejoso)}" placeholder="Nombre">
        </div>
      </div>
      <div class="field"><label class="field-label">Fecha de apertura</label><input type="date" id="f-fechaApertura" value="${p.fechaApertura||""}"></div>
      <div class="field">
        <label class="field-label">Fecha de vencimiento</label>
        <div class="fila">
          <input type="date" id="f-fechaVencimiento" value="${p.fechaVencimiento||""}">
          <button type="button" class="btn sm" id="f-venc-3m" title="Sumar 3 meses desde la fecha de apertura (o desde hoy si no hay apertura)">+3 meses</button>
          <button type="button" class="btn sm" id="f-venc-6m" title="Sumar 6 meses desde la fecha de apertura (o desde hoy si no hay apertura)">+6 meses</button>
        </div>
      </div>
      <div class="field"><label class="field-label">Prioridad</label><select id="f-prioridad">${["Alta","Media","Baja"].map(x=>`<option ${p.prioridad===x?"selected":""}>${x}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label class="field-label">Resumen del caso</label><textarea id="f-resumen" rows="3" placeholder="Qué pasó, en pocas líneas">${esc(p.resumen)}</textarea></div>
    <details class="mas"><summary>${isNew?"El proceso ya venía avanzado: poner etapa y fechas":"Etapa, fechas de cada etapa y observaciones"}</summary>
    <div class="grid2">
      <div class="field"><label class="field-label">Estado</label><select id="f-estado">${ESTADOS.map(e=>`<option ${p.estado===e?"selected":""}>${e}</option>`).join("")}</select>
        ${p.motivoArchivo==="Inhibitorio"&&p.estado==="Archivado"?`<div style="font-size:11px;color:var(--text-muted);margin-top:5px;">⚠️ Archivado automáticamente por Inhibitorio. Cambia el estado a otra opción distinta de "Archivado"/"Inhibitorio" para reactivarlo.</div>`:""}
      </div>
      ${FECHAS_FLUJO.map(f=>`<div class="field"><label class="field-label">${f.label}</label><input type="date" id="f-${f.key}" value="${p[f.key]||""}"></div>`).join("")}
      <div class="field"><label class="field-label" for="f-fechaCierre">Fecha del auto de cierre</label><input type="date" id="f-fechaCierre" value="${fechaCierre(p)}"></div>
    </div>
    <div class="field"><label class="field-label">Observaciones</label><textarea id="f-observaciones" rows="3">${esc(p.observaciones)}</textarea></div>
    </details>
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
      <button class="btn" id="btn-cancel-form">Cancelar</button>
      <button class="btn primary" id="btn-save-process">${isNew?"Crear proceso":"Guardar cambios"}</button>
    </div>`;
}
function bindResumenForm(p, id){
  const cancelBtn = document.getElementById("btn-cancel-form");
  cancelBtn.addEventListener("click", closeModal);
  const addMonthsToVencimiento = m=>{ document.getElementById("f-fechaVencimiento").value = sumarMeses(document.getElementById("f-fechaApertura").value, m); };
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
    const cierre = val("fechaCierre") || (updated.estado===CIERRE ? todayStr() : ""); // se lee antes de cerrar el formulario
    saveBtn.disabled = true; // evita crear el proceso dos veces con doble clic
    const { autoArchived, terminosCerrados:terminosAutoCompletados } = aplicarEtapa(p, updated, !id);
    if(id){
      try{
        const campos = {};
        ["radicado","investigado","quejoso","quejosoTipo","fechaApertura","fechaVencimiento","estado","prioridad","resumen","observaciones","motivoArchivo","actualizadoEn",
          ...FECHAS_FLUJO.map(f=>f.key)].forEach(k=>{ if(updated[k]!==undefined) campos[k] = updated[k]; });
        if(terminosAutoCompletados>0) campos.terminos = updated.terminos;
        await DB.patch("processes", id, campos);
        if(cierre) await guardarCierre(id, cierre);
        let histMsg = autoArchived? "Estado marcado como Inhibitorio → proceso archivado automáticamente" : "Información general actualizada";
        if(terminosAutoCompletados>0) histMsg += ` (${terminosAutoCompletados} término(s) de la etapa anterior marcados como cumplidos automáticamente)`;
        await logHistorial(id, histMsg);
        toast(autoArchived? "Proceso archivado automáticamente (Inhibitorio)" : (terminosAutoCompletados>0? `Proceso guardado (${terminosAutoCompletados} término(s) vencidos de la etapa anterior se marcaron como cumplidos)` : "Proceso guardado"),"ok");
        closeModal();
        await refreshAll();
      }catch(err){ toast("No se pudo guardar: "+(err.message||err),"err"); saveBtn.disabled = false; }
    } else {
      try{
        const newId = await createProcess(updated);
        if(STATE.me.role==="admin"){ // a los demás usuarios se lo asigna la base de datos
          const { error: asErr } = await sbClient.from("process_assignments").insert({process_id:newId, user_id:STATE.me.id});
          if(asErr) console.error("No se pudo autoasignar el proceso", asErr);
        }
        if(cierre) await guardarCierre(newId, cierre);
        await logHistorial(newId, autoArchived? "Proceso creado y archivado automáticamente (Inhibitorio)" : "Proceso creado");
        toast(autoArchived? "Proceso archivado automáticamente (Inhibitorio)" : "Proceso creado","ok");
        closeModal();
        await refreshAll();
        go("caso", newId);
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
  go("procesos", null, {force:true});
  await refreshAll();
}

/* ---- Acceso: asignar el proceso a perfiles de usuario ---- */
async function renderAccesoTab(id, destino){
  const wrap = destino || document.getElementById("acceso-wrap");
  const isAdmin = STATE.me && STATE.me.role === "admin";
  const [{ data: profiles, error: perr }, { data: asigns, error: aerr }] = await Promise.all([
    sbClient.from("profiles").select("id,email,role").order("email"),
    sbClient.from("process_assignments").select("user_id").eq("process_id", id),
  ]);
  if(!destino && STATE.currentProcessId!==id) return; // la respuesta llegó cuando ya se abrió otro proceso
  if(perr || aerr){ wrap.innerHTML = `<div class="empty-hint">No se pudo cargar la información de acceso.</div>`; return; }
  const assignedIds = new Set((asigns||[]).map(a=>a.user_id));
  if(!isAdmin){
    const assignedEmails = (profiles||[]).filter(p=>assignedIds.has(p.id)).map(p=>p.email);
    wrap.innerHTML = `
      ${assignedEmails.length? assignedEmails.map(e=>`<div class="access-row">${esc(e)}</div>`).join("") : `<div class="empty-hint">Nadie más tiene este proceso asignado todavía.</div>`}
      <div class="empty-hint" style="text-align:left;margin-top:10px;">Solo un administrador puede cambiar las asignaciones.</div>`;
    return;
  }
  wrap.innerHTML = `
    ${(profiles||[]).map(p=>`
      <label class="access-row">
        <input type="checkbox" data-assign-user="${p.id}" ${assignedIds.has(p.id)?"checked":""}>
        <div style="flex:1;">${esc(p.email)}</div>
        <span class="badge tag">${p.role==="admin"?"Administrador":"Usuario"}</span>
      </label>`).join("") || `<div class="empty-hint">No hay usuarios creados todavía.</div>`}`;
  wrap.querySelectorAll("[data-assign-user]").forEach(chk=> chk.addEventListener("change", async ()=>{
    const userId = chk.dataset.assignUser;
    if(chk.checked){
      const { error } = await sbClient.from("process_assignments").insert({process_id:id, user_id:userId});
      if(error){ toast("No se pudo asignar: "+error.message,"err"); chk.checked=false; return; }
      toast("Usuario asignado","ok"); refreshAll();
    } else {
      const { error } = await sbClient.from("process_assignments").delete().eq("process_id",id).eq("user_id",userId);
      if(error){ toast("No se pudo quitar el acceso: "+error.message,"err"); chk.checked=true; return; }
      toast("Acceso removido","ok"); refreshAll();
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

/* ---- Actuaciones ---- */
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
    await refreshAll();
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

/* ---- Crear documento: borrador de Word desde una plantilla (plantillas.js) ---- */
const FIRMAS_KEY = "ocid-doc-firmas"; // nombres de quienes firman: solo en este navegador
async function openCrearDocumento(id, previo){ // previo: {tipo, fecha, campos} para abrirlo ya lleno
  const p = STATE.processes.find(x=>x.id===id); if(!p) return;
  const personas = await DB.byIndex("personas","processId",id);
  if(STATE.currentProcessId!==id) return;
  const { TIPOS, TIPO_POR_ESTADO, SIN_IDENTIFICAR, crear } = Plantillas;
  let firmas = {}; try{ firmas = JSON.parse(localStorage.getItem(FIRMAS_KEY)) || {}; }catch(e){}
  const deRol = rol => personas.filter(x=>x.rol===rol);
  let invs = deRol("Investigado").map(x=>({ trat:"x", nombre:x.nombre||"", documento:x.documento||"", cargo:"" }));
  if(!invs.length) invs = [{ trat:"x", nombre:SIN_IDENTIFICAR.test(p.investigado||"") ? "" : (p.investigado||""), documento:"", cargo:"" }];
  const vals = {}, tocados = new Set(), grupos = [...new Set(Object.values(TIPOS).map(t=>t.g))];
  const trat = (attr, v, label) => `<select ${attr} aria-label="${label}"><option value="x">Señor(a)</option><option value="f" ${v==="f"?"selected":""}>Señora</option><option value="m" ${v==="m"?"selected":""}>Señor</option></select>`;
  const firma = (k,l,ph) => `<div class="field"><label class="field-label" for="cd-f-${k}">${l}</label><input type="text" id="cd-f-${k}" data-firma="${k}" value="${esc(firmas[k]||"")}" placeholder="${ph}"></div>`;
  const ov = smallModal("Crear documento", `
    <div class="field"><label class="field-label" for="cd-tipo">Documento</label><select id="cd-tipo">${grupos.map(g=>`<optgroup label="${g}">${Object.entries(TIPOS).filter(([,t])=>t.g===g).map(([k,t])=>`<option value="${k}">${t.n}</option>`).join("")}</optgroup>`).join("")}</select></div>
    <p class="ayuda">Llena lo que tengas. Lo que dejes vacío sale en amarillo en Word para completarlo allí.</p>
    <div class="field"><label class="field-label" for="cd-fecha">Fecha del documento</label><input type="date" id="cd-fecha" value="${todayStr()}"></div>
    <fieldset class="cd-grupo" id="cd-invs"><legend>Persona investigada</legend><div id="cd-inv-lista"></div><button type="button" class="btn sm" id="cd-inv-mas">+ Otra persona</button></fieldset>
    <fieldset class="cd-grupo" id="cd-quejoso"><legend>${p.quejosoTipo==="Informante"?"Informante":"Quejoso"}</legend><div class="fila">${trat('id="cd-q-trat"',"x","Tratamiento")}<input type="text" id="cd-q-nombre" aria-label="Nombre" value="${esc(p.quejoso||"")}"></div></fieldset>
    <div id="cd-campos"></div>
    <details class="cd-firmas" ${firmas.jefe?"":"open"}><summary>Firmas</summary>
      <div class="field"><label class="field-label" for="cd-f-jefe">Jefe de la Oficina</label><div class="fila"><select data-firma="jefeTrat" aria-label="Artículo"><option value="m">el Jefe</option><option value="f" ${firmas.jefeTrat==="f"?"selected":""}>la Jefe</option></select><input type="text" id="cd-f-jefe" data-firma="jefe" value="${esc(firmas.jefe||"")}" placeholder="Nombre completo"></div></div>
      ${firma("comisionado","A quién se comisiona para las pruebas","Nombre y cargo")}${firma("proyecto","Proyectó","Nombre y cargo")}${firma("reviso","Revisó","Nombre y cargo")}
      <p class="ayuda">Se recuerdan solo en este navegador.</p></details>
    <div class="acciones"><button class="btn" id="cd-cancel">Cancelar</button><button class="btn primary" id="cd-crear">Descargar Word</button></div>`, {locked:true});
  const $ = s=> ov.querySelector(s);
  const pintarInvs = ()=>{
    $("#cd-inv-lista").innerHTML = invs.map((v,i)=>`<div class="cd-persona" data-i="${i}"><div class="fila">${trat('data-c="trat"',v.trat,"Tratamiento")}<input type="text" data-c="nombre" aria-label="Nombre" placeholder="Nombre" value="${esc(v.nombre)}">${invs.length>1?`<button type="button" class="btn sm ghost" data-quitar aria-label="Quitar a ${esc(v.nombre||"esta persona")}">✕</button>`:""}</div>
      <div class="fila"><input type="text" data-c="documento" aria-label="Cédula" placeholder="Cédula" value="${esc(v.documento)}"><input type="text" data-c="cargo" aria-label="Cargo, código y grado" placeholder="Cargo, código y grado" value="${esc(v.cargo)}"></div></div>`).join("");
    ov.querySelectorAll(".cd-persona").forEach(el=>{
      const i = Number(el.dataset.i);
      el.querySelectorAll("[data-c]").forEach(inp=> inp.addEventListener("input",()=>{ invs[i][inp.dataset.c] = inp.value; }));
      el.querySelector("[data-quitar]")?.addEventListener("click",()=>{ invs.splice(i,1); pintarInvs(); });
    });
  };
  const inicial = c => { const [rol,k] = c.per||[]; return (rol && (deRol(rol)[0]||{})[k]) || (c.v && c.v(p)) || ""; };
  const pintarCampos = ()=>{
    const T = TIPOS[$("#cd-tipo").value];
    $("#cd-invs").classList.toggle("hidden", !!T.sinInv);
    $("#cd-inv-mas").classList.toggle("hidden", !!T.uno);
    $("#cd-quejoso").classList.toggle("hidden", !(T.asunto || T.quejoso));
    $("#cd-campos").innerHTML = T.campos.map(c=>{
      const k = c.k, v = tocados.has(k) ? vals[k] : inicial(c), at = `id="cd-${k}" data-k="${k}"`;
      const ctl = c.t==="sel" ? `<select ${at}>${c.elegir?'<option value="">Elegir…</option>':""}${c.o.map(o=>`<option ${o===v?"selected":""}>${esc(o)}</option>`).join("")}</select>`
        : c.t==="area"||c.t==="lista" ? `<textarea ${at} rows="${c.t==="lista"?3:4}">${esc(v)}</textarea>`
        : `<input type="${c.t||"text"}" ${at} value="${esc(v)}" placeholder="${esc(c.ph||"")}">`;
      return `<div class="field"><label class="field-label" for="cd-${k}">${esc(c.l)}</label>${ctl}</div>`;
    }).join("");
    ov.querySelectorAll("[data-k]").forEach(el=> el.addEventListener("input",()=>{ vals[el.dataset.k] = el.value; tocados.add(el.dataset.k); }));
  };
  $("#cd-tipo").value = (previo && previo.tipo) || TIPO_POR_ESTADO[p.estado] || "pruebas";
  if(previo){ if(previo.fecha) $("#cd-fecha").value = previo.fecha; Object.entries(previo.campos||{}).forEach(([k,v])=>{ vals[k] = v; tocados.add(k); }); }
  pintarInvs(); pintarCampos();
  $("#cd-tipo").addEventListener("change", pintarCampos);
  $("#cd-inv-mas").addEventListener("click",()=>{ invs.push({trat:"x",nombre:"",documento:"",cargo:""}); pintarInvs(); ov.querySelector(".cd-persona:last-child [data-c=nombre]").focus(); });
  $("#cd-cancel").addEventListener("click",()=>{ if(!tocados.size || confirm("¿Cerrar sin crear el documento? Se pierde lo que escribiste.")) ov.remove(); });
  $("#cd-crear").addEventListener("click", async ()=>{
    const tipo = $("#cd-tipo").value, T = TIPOS[tipo], btn = $("#cd-crear"), campos = {};
    ov.querySelectorAll("[data-k]").forEach(el=>{ campos[el.dataset.k] = el.value; });
    ov.querySelectorAll("[data-firma]").forEach(el=>{ firmas[el.dataset.firma] = el.value.trim(); });
    try{ localStorage.setItem(FIRMAS_KEY, JSON.stringify(firmas)); }catch(e){}
    btn.disabled = true;
    try{
      const { blob, nombre, huecos } = await crear(tipo, { radicado:p.radicado, fecha:$("#cd-fecha").value, fechaInforme:p.fechaInforme, campos, firmas,
        investigados: T.uno ? invs.slice(0,1) : invs, quejoso:{ trat:$("#cd-q-trat").value, nombre:$("#cd-q-nombre").value, tipo:p.quejosoTipo } });
      downloadBlob(blob, blob.type, nombre);
      ov.remove();
      toast(huecos ? `Borrador descargado. Revisa en Word ${huecos===1?"el texto":"los "+huecos+" textos"} en amarillo.` : "Borrador descargado. Revísalo antes de firmar.","ok");
    }catch(err){ btn.disabled = false; toast("No se pudo crear el documento: "+err.message,"err"); return; }
    await logHistorial(id, `Borrador creado: ${T.n}`);
    if(STATE.currentProcessId===id) renderHistorialTab(id);
  });
}

/* ---- Documentos ---- */
async function renderDocumentosTab(id){
  const docs = await DB.byIndex("documentos","processId",id);
  if(STATE.currentProcessId!==id) return;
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
    return `<div class="doc-folder"><h4>${f} <span style="color:var(--text-muted);font-weight:600;">(${items.length})</span></h4>
      ${items.length? items.map(d=>`<div class="doc-item">
          <span>${docIcon(d)}</span><div class="fn">${esc(d.nombre)}</div><div class="fsz">${(d.tamano/1024).toFixed(1)} KB</div>
          <button class="btn sm ghost" data-view-doc="${d.id}">Ver</button>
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

/* ---- Personas ---- */
async function renderPersonasTab(id){
  const personas = await DB.byIndex("personas","processId",id);
  if(STATE.currentProcessId!==id) return;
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
  if(STATE.currentProcessId!==id) return;
  wrap.innerHTML = `
    <div class="card panel" style="margin-bottom:16px;">
      <textarea class="notes-area" id="notas-area" placeholder="Escribe una nota. **negrita**, *cursiva*, - lista" aria-label="Nueva nota"></textarea>
      <div style="display:flex;justify-content:flex-end;margin-top:10px;"><button class="btn primary" id="notas-save">Guardar nota</button></div>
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
      </div>`).join("") : `<div class="empty-hint">Aún no hay notas. </div>`}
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
  if(STATE.currentProcessId!==id) return;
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
    <div style="font-size:11.5px;color:var(--text-muted);margin:-4px 0 12px;">Se envía a la misma hora que WhatsApp y las notificaciones de la app (se cambia en «Hora de las alertas»).</div>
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
const CLICKABLE = ".alert-row[data-pid],.kcard,.cal-evt[data-pid],.pal-item,#data-table th,#data-table tbody tr[data-id]";
let labelSeq = 0;
function enhance(root){
  root.querySelectorAll(CLICKABLE).forEach(el=>{
    if(el.hasAttribute("tabindex")) return;
    el.tabIndex = 0;
    if(!/^(TR|TH)$/.test(el.tagName)) el.setAttribute("role","button");
  });
  root.querySelectorAll("label.field-label:not([for])").forEach(l=>{
    const f = l.parentElement.querySelector("input,select,textarea");
    if(!f || l.contains(f)) return;
    if(!f.id) f.id = "campo-"+(++labelSeq);
    l.htmlFor = f.id;
  });
}
enhance(document);
new MutationObserver(ms=>{ new Set(ms.filter(m=>m.addedNodes.length).map(m=>m.target)).forEach(enhance); }).observe(document.body,{childList:true,subtree:true});

function topOverlay(){
  const open = [...document.querySelectorAll("#modal-overlay.open,#doc-viewer-overlay.open,.small-modal-overlay,#palette-overlay.open,#login-overlay.open")];
  return open.sort((a,b)=> (Number(getComputedStyle(a).zIndex)||0)-(Number(getComputedStyle(b).zIndex)||0)).pop();
}
document.addEventListener("keydown",(e)=>{
  if((e.key==="Enter"||e.key===" ") && e.target.matches && e.target.matches(CLICKABLE)){ e.preventDefault(); e.target.click(); return; }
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
    if(localStorage.getItem("ocid-theme")==="dark") setTheme("dark");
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
