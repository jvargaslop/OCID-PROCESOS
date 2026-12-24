// ============================================================
// Edge Function: daily-alerts
// Revisa los vencimientos y avisa por WhatsApp (CallMeBot), Telegram y por
// notificaciones push de la app, sin necesidad de tener la página abierta.
//
// La dispara pg_cron cada hora (x-cron-secret). La función decide si ya
// es la hora configurada (por defecto 8:00 a.m., hora de Colombia) y si
// ya se ejecutó hoy.
//
// AL CREARLA EN SUPABASE:
//   • Nombre exacto: daily-alerts
//   • Desactiva "Verify JWT" (la función se protege sola con la clave ocid_cron_secret de Vault y con
//     la sesión del usuario; el verificador automático no entiende las llaves nuevas).
//   • Secretos requeridos: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (la clave del cron la crea la migración, en Vault)
//   • Telegram: secreto TELEGRAM_BOT_TOKEN (token de @BotFather). El Chat ID se guarda en app_meta (telegramConfig).
//   • Los plazos se cuentan en DÍAS HÁBILES (sin fines de semana ni festivos de Colombia),
//     igual que la pestaña Términos de la app.
//   • Solo si el log dice "Falta la llave de servicio": crea el secreto SB_SECRET_KEY
//     con una "secret key" (Project Settings → API Keys).
// ============================================================
import { createClient } from "npm:@supabase/supabase-js@2";
import { sendNotification } from "npm:web-push-neo@0.1.2";

const THRESHOLDS = [7, 3, 1, 0];  // días antes del vencimiento en que se avisa (0 = el mismo día)
const EVENT_THRESHOLDS = [7, 3, 1, 0]; // días (calendario) antes de un evento del calendario en que se avisa
const CATCHUP_LIMIT = -30;        // no se avisa de procesos vencidos hace más de 30 días
const MAX_ITEMS_WHATSAPP = 15;    // máximo de líneas en un mensaje de WhatsApp / Telegram
const DEFAULT_HOUR = 8;           // hora por defecto (Colombia)

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

/* ---------- utilidades de fecha (Colombia = UTC-5, sin horario de verano) ---------- */
function bogota(ms: number = Date.now()) {
  const d = new Date(ms - 5 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}
function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86400000);
}
/* ---------- días hábiles (mismo cálculo que app.js) ---------- */
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDaysU = (d: Date, n: number) => { const r = new Date(d); r.setUTCDate(r.getUTCDate() + n); return r; };
const UTC = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
function nextMonday(d: Date) { const wd = d.getUTCDay(); if (wd === 1) return new Date(d); return addDaysU(d, wd === 0 ? 1 : (8 - wd) % 7 || 7); }
function easterDate(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return UTC(y, mo - 1, da);
}
const holidayCache: Record<number, Set<string>> = {};
function holidays(y: number): Set<string> {
  if (holidayCache[y]) return holidayCache[y];
  const l: string[] = []; const p = (d: Date) => l.push(ymd(d));
  [[0, 1], [4, 1], [6, 20], [7, 7], [11, 8], [11, 25]].forEach(([m, d]) => p(UTC(y, m, d)));
  [[0, 6], [2, 19], [5, 29], [7, 15], [9, 12], [10, 1], [10, 11]].forEach(([m, d]) => p(nextMonday(UTC(y, m, d))));
  const e = easterDate(y);
  p(addDaysU(e, -3)); p(addDaysU(e, -2)); p(nextMonday(addDaysU(e, 39))); p(nextMonday(addDaysU(e, 60))); p(nextMonday(addDaysU(e, 68)));
  return (holidayCache[y] = new Set(l));
}
function isBusinessDay(d: Date): boolean {
  const wd = d.getUTCDay();
  return wd !== 0 && wd !== 6 && !holidays(d.getUTCFullYear()).has(ymd(d));
}
// Días hábiles entre dos fechas "YYYY-MM-DD" (negativo si `to` ya pasó). Igual que businessDaysBetween de la app.
function businessDaysBetween(from: string, to: string): number {
  if (to < from) return -businessDaysBetween(to, from);
  let d = new Date(from + "T00:00:00Z"), n = 0;
  while (ymd(d) !== to) { d = addDaysU(d, 1); if (isBusinessDay(d)) n++; }
  return n;
}

function fmt(d: string): string {
  const [y, m, dd] = d.split("-");
  return `${dd}/${m}/${y}`;
}
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/* ---------- llave de servicio (acceso completo a la base, solo vive aquí) ---------- */
function getServiceKey(): string {
  const direct = Deno.env.get("SB_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (direct) return direct;
  const multi = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (multi) {
    try {
      const o = JSON.parse(multi);
      const v = typeof o === "string" ? o : Array.isArray(o) ? o[0] : Object.values(o)[0];
      if (typeof v === "string" && v) return v;
    } catch { return multi; }
  }
  throw new Error("Falta la llave de servicio. Crea el secreto SB_SECRET_KEY con una 'secret key' de Supabase (Project Settings → API Keys).");
}

/* ---------- lectura/escritura de configuración ---------- */
async function getMeta(admin: any, key: string) {
  const { data, error } = await admin.from("app_meta").select("value").eq("key", key).maybeSingle();
  if (error) throw error;
  return data?.value ?? null;
}
async function setMeta(admin: any, key: string, value: unknown) {
  const { error } = await admin.from("app_meta").upsert({ key, value });
  if (error) throw error;
}

/* ---------- qué alertas toca enviar ---------- */
type Item = {
  processId: number;
  radicado: string;
  label: string | null;
  due: string;
  daysLeft: number;
  source: { kind: "general" } | { kind: "termino"; index: number } | { kind: "evento"; actId: number; hora: string };
  crossed: number[];
};

function collectItems(processes: any[], today: string): Item[] {
  const items: Item[] = [];
  for (const p of processes) {
    if (p.estado === "Archivado") continue;
    const check = (dueRaw: unknown, sent: any, source: Item["source"], label: string | null) => {
      if (typeof dueRaw !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(dueRaw)) return;
      const due = dueRaw.slice(0, 10);
      const dl = businessDaysBetween(today, due);
      if (dl < CATCHUP_LIMIT) return; // en días hábiles
      const already: number[] = (sent && sent[due]) || [];
      const crossed = THRESHOLDS.filter((th) => dl <= th && !already.includes(th));
      if (crossed.length) items.push({ processId: p.id, radicado: p.radicado || "", label, due, daysLeft: dl, source, crossed });
    };
    check(p.fechaVencimiento, p.wa_sent, { kind: "general" }, null);
    (Array.isArray(p.terminos) ? p.terminos : []).forEach((t: any, i: number) => {
      if (t && !t.cumplido) check(t.fechaVence, t._waSent, { kind: "termino", index: i }, t.nombre || "Término");
    });
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft);
}

// Eventos del calendario (tabla actuaciones): se avisan por días de CALENDARIO, con la hora si la tienen.
function collectEvents(acts: any[], processes: any[], today: string): Item[] {
  const byId = new Map<number, any>(processes.map((p: any) => [p.id, p]));
  const items: Item[] = [];
  for (const a of acts) {
    const p = byId.get(a.process_id);
    if (!p || a.completado) continue; // proceso archivado/inexistente o evento ya cumplido
    if (typeof a.fecha !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(a.fecha)) continue;
    const due = a.fecha.slice(0, 10);
    const dl = daysBetween(today, due);
    if (dl < 0) continue;
    const already: number[] = (a.alerts_sent && a.alerts_sent[due]) || [];
    const crossed = EVENT_THRESHOLDS.filter((th) => dl <= th && !already.includes(th));
    if (crossed.length) {
      items.push({ processId: p.id, radicado: p.radicado || "", label: a.titulo || "Evento", due, daysLeft: dl,
        source: { kind: "evento", actId: a.id, hora: a.hora || "" }, crossed });
    }
  }
  return items;
}

// `cal` = días de calendario: decide si es hoy, mañana o ya venció. Con solo días hábiles, un término
// que vence el sábado aparecía el viernes como "vence hoy".
function daysText(dl: number, cal: number): string {
  if (cal < 0) return dl === 0 ? "vencido" : `vencido hace ${Math.abs(dl)} día(s) hábil(es)`;
  if (cal === 0) return "vence HOY";
  if (cal === 1) return "vence mañana";
  if (dl === 0) return `vence en ${cal} días, sin días hábiles de por medio`;
  if (dl === 1) return "vence en 1 día hábil";
  return `vence en ${dl} días hábiles`;
}
function itemLine(it: Item, today: string): string {
  if (it.source.kind === "evento") {
    const hora = it.source.hora ? ` ${it.source.hora}` : "";
    const cuando = it.daysLeft === 0 ? "es HOY" : it.daysLeft === 1 ? "es mañana" : `es en ${it.daysLeft} días`;
    return `📅 ${it.radicado || "(sin radicado)"} · ${it.label}: ${cuando} (${fmt(it.due)}${hora})`;
  }
  const term = it.label ? ` · ${it.label}` : "";
  return `${it.radicado || "(sin radicado)"}${term}: ${daysText(it.daysLeft, daysBetween(today, it.due))} (${fmt(it.due)})`;
}
function whatsappText(items: Item[], today: string): string {
  const shown = items.slice(0, MAX_ITEMS_WHATSAPP);
  const lines = shown.map((it) => "• " + itemLine(it, today));
  if (items.length > shown.length) lines.push(`… y ${items.length - shown.length} más`);
  return `⚠️ OCID PROCESOS — alertas de vencimiento, días hábiles (${fmt(today)})\n` + lines.join("\n");
}
function pushBody(items: Item[], today: string): string {
  if (items.length === 1) return itemLine(items[0], today);
  const first = items.slice(0, 2).map((it) => itemLine(it, today)).join(" | ");
  const more = items.length > 2 ? ` | y ${items.length - 2} más` : "";
  return `${items.length} alertas de vencimiento: ${first}${more}`.slice(0, 230);
}

/* ---------- WhatsApp (CallMeBot) ---------- */
async function sendWhatsapp(cfg: any, text: string, requireEnabled: boolean) {
  if (!cfg || !cfg.phone || !cfg.apikey) return { attempted: false, ok: false, detail: "Falta el número o la API key de CallMeBot" };
  if (requireEnabled && !cfg.enabled) return { attempted: false, ok: false, detail: "El envío por WhatsApp está desactivado" };
  let phone = String(cfg.phone).replace(/[^\d+]/g, "");
  if (!phone.startsWith("+")) phone = "+57" + phone.replace(/^0+/, "");
  const url = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(String(cfg.apikey))}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    const body = (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    const ok = res.status === 200 && !/error|invalid|incorrect|not allowed|wrong/i.test(body);
    return { attempted: true, ok, status: res.status, detail: body };
  } catch (e) {
    return { attempted: true, ok: false, detail: String((e as Error)?.message || e) };
  }
}

/* ---------- Telegram ---------- */
async function sendTelegram(cfg: any, text: string, requireEnabled: boolean) {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
  if (!token) return { attempted: false, ok: false, detail: "Falta el secreto TELEGRAM_BOT_TOKEN en Supabase" };
  if (!cfg || !cfg.chatId) return { attempted: false, ok: false, detail: "Falta el Chat ID de Telegram" };
  if (requireEnabled && !cfg.enabled) return { attempted: false, ok: false, detail: "El envío por Telegram está desactivado" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: String(cfg.chatId).trim(), text: text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(20000),
    });
    const j = await res.json().catch(() => ({}));
    return { attempted: true, ok: !!j.ok, status: res.status, detail: j.ok ? "" : String(j.description || "Error de Telegram").slice(0, 200) };
  } catch (e) {
    return { attempted: true, ok: false, detail: String((e as Error)?.message || e) };
  }
}

/* ---------- Notificaciones push ---------- */
function vapidDetails() {
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) return null;
  return { subject: Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com", publicKey, privateKey };
}
async function pushTo(admin: any, subs: any[], payload: unknown, vapid: any) {
  let delivered = 0, failed = 0, removed = 0;
  for (const sub of subs) {
    try {
      await sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth_key } },
        JSON.stringify(payload),
        { vapidDetails: vapid, TTL: 12 * 3600, urgency: "high", signal: AbortSignal.timeout(15000) },
      );
      delivered++;
    } catch (e: any) {
      const code = e?.statusCode;
      if (code === 404 || code === 410) {
        await admin.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
        removed++;
      } else {
        failed++;
        console.error("Fallo al enviar push:", code, e?.message || e);
      }
    }
  }
  return { delivered, failed, removed };
}

/* ---------- el trabajo principal ---------- */
async function runAlerts(admin: any, force: boolean) {
  const now = bogota();
  const cfg = (await getMeta(admin, "whatsappConfig")) || {};
  const hour = Number.isInteger(cfg.hora) && cfg.hora >= 0 && cfg.hora <= 23 ? cfg.hora : DEFAULT_HOUR;
  const state = (await getMeta(admin, "alertsState")) || {};

  if (!force) {
    if (now.hour < hour) return { ok: true, skipped: `Aún no es la hora programada (${hour}:00, hora de Colombia)` };
    if (state.lastRun === now.date) return { ok: true, skipped: "Ya se ejecutó hoy" };
  }

  const { data: processes, error } = await admin.from("processes").select("*").neq("estado", "Archivado");
  if (error) throw error;
  const { data: acts, error: actsErr } = await admin.from("actuaciones").select("*").gte("fecha", now.date);
  if (actsErr) console.error("No se pudieron leer los eventos del calendario", actsErr.message);
  const items = [...collectItems(processes || [], now.date), ...collectEvents(acts || [], processes || [], now.date)]
    .sort((a, b) => a.daysLeft - b.daysLeft);
  if (!items.length) {
    if (!force) await setMeta(admin, "alertsState", { ...state, lastRun: now.date });
    return { ok: true, items: 0, message: "No hay alertas pendientes por enviar" };
  }

  const delivered = new Set<number>();

  // 1) WhatsApp: un solo mensaje con todas las alertas
  const wa = await sendWhatsapp(cfg, whatsappText(items, now.date), true);
  if (wa.ok) items.forEach((_, i) => delivered.add(i));

  // 1b) Telegram: mismo texto, mismo canal de entrega (solo si está activado)
  const tgCfg = (await getMeta(admin, "telegramConfig")) || {};
  const telegram = tgCfg.enabled
    ? await sendTelegram(tgCfg, whatsappText(items, now.date), true)
    : { attempted: false, ok: false, detail: "Telegram desactivado" };
  if (telegram.ok) items.forEach((_, i) => delivered.add(i));

  // 2) Push: a cada usuario solo lo que le corresponde (admins ven todo; los demás, lo asignado)
  const push = { delivered: 0, failed: 0, removed: 0 };
  const vapid = vapidDetails();
  if (vapid) {
    const { data: subs } = await admin.from("push_subscriptions").select("*");
    if (subs && subs.length) {
      const { data: profiles } = await admin.from("profiles").select("id,role");
      const { data: assigns } = await admin.from("process_assignments").select("process_id,user_id");
      const adminIds = new Set((profiles || []).filter((p: any) => p.role === "admin").map((p: any) => p.id));
      const assigned = new Map<number, Set<string>>();
      (assigns || []).forEach((a: any) => {
        if (!assigned.has(a.process_id)) assigned.set(a.process_id, new Set());
        assigned.get(a.process_id)!.add(a.user_id);
      });
      const canSee = (uid: string, pid: number) => adminIds.has(uid) || !!assigned.get(pid)?.has(uid);
      const byUser = new Map<string, any[]>();
      subs.forEach((s: any) => { if (!byUser.has(s.user_id)) byUser.set(s.user_id, []); byUser.get(s.user_id)!.push(s); });
      for (const [uid, userSubs] of byUser) {
        const mine = items.map((it, i) => ({ it, i })).filter((x) => canSee(uid, x.it.processId));
        if (!mine.length) continue;
        const r = await pushTo(admin, userSubs, { title: "OCID PROCESOS", body: pushBody(mine.map((x) => x.it), now.date), url: "./", tag: "ocid-alertas" }, vapid);
        push.delivered += r.delivered; push.failed += r.failed; push.removed += r.removed;
        if (r.delivered > 0) mine.forEach((x) => delivered.add(x.i));
      }
    }
  }

  // 3) Marcar como avisadas solo las alertas que sí llegaron por algún canal
  const byProcess = new Map<number, Item[]>();
  items.forEach((it, i) => {
    if (!delivered.has(i)) return;
    if (!byProcess.has(it.processId)) byProcess.set(it.processId, []);
    byProcess.get(it.processId)!.push(it);
  });
  for (const [pid, its0] of byProcess) {
    // Los eventos del calendario se marcan en su propia fila (actuaciones.alerts_sent)
    for (const it of its0.filter((x) => x.source.kind === "evento")) {
      const a = (acts || []).find((x: any) => x.id === (it.source as any).actId);
      const sent = { ...((a && a.alerts_sent) || {}) } as Record<string, number[]>;
      sent[it.due] = [...new Set([...(sent[it.due] || []), ...it.crossed])].sort((x, y) => y - x);
      const { error: evErr } = await admin.from("actuaciones").update({ alerts_sent: sent }).eq("id", (it.source as any).actId);
      if (evErr) console.error("No se pudo marcar el evento", (it.source as any).actId, evErr.message);
    }
    const its = its0.filter((x) => x.source.kind !== "evento");
    if (!its.length) continue;
    const p = (processes || []).find((x: any) => x.id === pid);
    const waSent: Record<string, number[]> = { ...(p.wa_sent || {}) };
    const terms: any[] = Array.isArray(p.terminos) ? p.terminos.map((t: any) => ({ ...t })) : [];
    let waChanged = false, termsChanged = false;
    const merge = (prev: number[] | undefined, add: number[]) => [...new Set([...(prev || []), ...add])].sort((a, b) => b - a);
    for (const it of its) {
      if (it.source.kind === "general") {
        waSent[it.due] = merge(waSent[it.due], it.crossed); waChanged = true;
      } else {
        const t = terms[(it.source as { kind: "termino"; index: number }).index];
        t._waSent = { ...(t._waSent || {}), [it.due]: merge((t._waSent || {})[it.due], it.crossed) };
        termsChanged = true;
      }
    }
    const patch: Record<string, unknown> = {};
    if (waChanged) patch.wa_sent = waSent;
    if (termsChanged) patch.terminos = terms;
    const { error: upErr } = await admin.from("processes").update(patch).eq("id", pid);
    if (upErr) console.error("No se pudo marcar el proceso", pid, upErr.message);
  }

  // Se guarda el resultado aunque falle, para que la app pueda mostrarlo. Sin lastRun se reintenta en una hora.
  if (!force) {
    await setMeta(admin, "alertsState", { ...state, ...(delivered.size > 0 ? { lastRun: now.date } : {}),
      lastAttempt: new Date().toISOString(), whatsapp: wa, telegram, push });
  }

  return {
    ok: true,
    items: items.length,
    delivered: delivered.size,
    whatsapp: wa,
    telegram,
    push,
    note: delivered.size === 0 ? "Ningún canal pudo entregar las alertas (revisa WhatsApp/Telegram o activa notificaciones en algún dispositivo)" : undefined,
  };
}

/* ---------- servidor ---------- */
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "run");
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, getServiceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // ¿Quién llama? el programador (cron) o un usuario con sesión
    const cronSecret = Deno.env.get("CRON_SECRET") || "";
    const sentSecret = req.headers.get("x-cron-secret") || "";
    let isCron = cronSecret.length >= 16 && safeEqual(sentSecret, cronSecret);
    if (!isCron && sentSecret) {
      const { data, error } = await admin.rpc("check_cron_secret", { p_secret: sentSecret });
      if (error) console.error("No se pudo comprobar la clave del cron:", error.message);
      isCron = data === true;
      if (!isCron) console.error("Clave del cron incorrecta: las alertas automáticas NO se están enviando");
    }

    let caller: { id: string; role: string } | null = null;
    if (!isCron) {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      if (!token) return json({ error: "No autorizado" }, 401);
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data?.user) return json({ error: "Sesión no válida" }, 401);
      const { data: prof } = await admin.from("profiles").select("role").eq("id", data.user.id).maybeSingle();
      caller = { id: data.user.id, role: prof?.role || "user" };
    }
    const isAdmin = isCron || caller?.role === "admin";

    switch (action) {
      case "run":
        if (!isCron) return json({ error: "Esta acción solo la puede ejecutar el programador" }, 403);
        return json(await runAlerts(admin, false));

      case "run_now":
        if (!isAdmin) return json({ error: "Solo un administrador puede ejecutar la revisión" }, 403);
        return json(await runAlerts(admin, true));

      case "public_key":
        return json({ publicKey: Deno.env.get("VAPID_PUBLIC_KEY") || null });

      case "test_push": {
        if (!caller) return json({ error: "Se requiere una sesión de usuario" }, 401);
        const vapid = vapidDetails();
        if (!vapid) return json({ ok: false, error: "Faltan los secretos VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY en Supabase" }, 400);
        const { data: subs } = await admin.from("push_subscriptions").select("*").eq("user_id", caller.id);
        if (!subs || !subs.length) return json({ ok: false, error: "Este usuario no tiene ningún dispositivo con notificaciones activadas" }, 400);
        const r = await pushTo(admin, subs, { title: "OCID PROCESOS", body: "✅ Las notificaciones funcionan correctamente.", url: "./", tag: "ocid-prueba" }, vapid);
        return json({ ok: r.delivered > 0, ...r });
      }

      case "test_whatsapp": {
        if (!isAdmin) return json({ error: "Solo un administrador puede probar WhatsApp" }, 403);
        const cfg = await getMeta(admin, "whatsappConfig");
        const r = await sendWhatsapp(cfg, "✅ Prueba desde el servidor de OCID PROCESOS: las alertas automáticas por WhatsApp funcionan.", false);
        return json(r, r.ok ? 200 : 400);
      }

      case "test_telegram": {
        if (!isAdmin) return json({ error: "Solo un administrador puede probar Telegram" }, 403);
        const tcfg = await getMeta(admin, "telegramConfig");
        const r = await sendTelegram(tcfg, "✅ Prueba desde el servidor de OCID PROCESOS: las alertas por Telegram funcionan.", false);
        return json(r, r.ok ? 200 : 400);
      }

      default:
        return json({ error: "Acción desconocida" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
