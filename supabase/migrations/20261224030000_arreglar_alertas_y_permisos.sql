-- 1) ALERTAS: el programador y la función usaban claves distintas y todo envío se rechazaba (401).
--    Ahora la clave se genera aquí, vive cifrada en Vault y ambos lados leen la misma.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'ocid_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'ocid_cron_secret', 'Clave pg_cron -> daily-alerts');
  end if;
end $$;

create or replace function public.check_cron_secret(p_secret text)
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select s.decrypted_secret = p_secret from vault.decrypted_secrets s where s.name = 'ocid_cron_secret'), false);
$$;
revoke all on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

select cron.schedule('ocid-alertas', '0 * * * *', $cron$
  select net.http_post(
    url := 'https://ntuunyaqxqcylfthzfoo.supabase.co/functions/v1/daily-alerts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'ocid_cron_secret')
    ),
    body := jsonb_build_object('action', 'run'),
    timeout_milliseconds := 60000
  );
$cron$);

-- 2) EVENTOS: faltaba la columna donde se marca qué aviso ya se envió (se habrían repetido cada día).
alter table public.actuaciones add column if not exists alerts_sent jsonb default '{}'::jsonb;

-- 3) CREAR PROCESOS: un usuario no administrador queda asignado a lo que crea; sin esto no podía ni verlo.
create or replace function public.asignar_creador()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is not null and not exists (select 1 from profiles where id = auth.uid() and role = 'admin') then
    insert into process_assignments (process_id, user_id) values (new.id, auth.uid()) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function public.asignar_creador() from public, anon, authenticated;
drop trigger if exists asignar_creador on public.processes;
create trigger asignar_creador after insert on public.processes for each row execute function public.asignar_creador();

-- 4) DOCUMENTOS: estas reglas antiguas dejaban a cualquier usuario leer y borrar los archivos de todos los
--    procesos. Quedan vigentes las reglas "... de sus procesos".
drop policy if exists "Autenticados leen documentos" on storage.objects;
drop policy if exists "Autenticados suben documentos" on storage.objects;
drop policy if exists "Autenticados borran documentos" on storage.objects;

-- 5) ENLACES COMPARTIDOS: enviar solo lo que la página muestra (antes incluía cédulas, correos y datos internos).
create or replace function public.get_shared_process(p_token text, p_password text)
returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $$
declare
  v_link share_links%rowtype;
begin
  select * into v_link from share_links where token = p_token and active = true;
  if v_link.id is null then raise exception 'Este enlace no existe o fue desactivado'; end if;
  if v_link.password_hash <> crypt(p_password, v_link.password_hash) then raise exception 'Clave incorrecta'; end if;
  return (
    select jsonb_build_object(
      'process', jsonb_build_object('radicado', pr.radicado, 'estado', pr.estado, 'investigado', pr.investigado,
        'quejoso', pr.quejoso, 'quejosoTipo', pr."quejosoTipo", 'fechaApertura', pr."fechaApertura",
        'fechaVencimiento', pr."fechaVencimiento", 'prioridad', pr.prioridad, 'observaciones', pr.observaciones),
      'actuaciones', coalesce((select jsonb_agg(jsonb_build_object('titulo', a.titulo, 'fecha', a.fecha, 'hora', a.hora,
        'descripcion', a.descripcion) order by a.fecha) from actuaciones a where a.process_id = pr.id), '[]'::jsonb),
      'personas', coalesce((select jsonb_agg(jsonb_build_object('rol', pe.rol, 'nombre', pe.nombre, 'telefono', pe.telefono))
        from personas pe where pe.process_id = pr.id), '[]'::jsonb),
      'enlace_expediente', v_link.enlace_expediente,
      'enlace_anexos', v_link.enlace_anexos)
    from processes pr where pr.id = v_link.process_id);
end $$;
