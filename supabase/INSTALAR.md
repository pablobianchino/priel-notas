# Resumen diario de Pendientes por WhatsApp — instalación

Piezas:
- `functions/pendientes-whatsapp/` → función de Supabase. Manda el resumen y es la API de la página de la lista.
- `../hecho.html` + `../vercel.json` → página `/h/<token>` en la app (Vercel).
- `../sw.js` → el service worker no cachea `/h/…`.
- pg_cron → de lunes a sábado: Personales a las 8:00 y Laborales a las 8:30 (solo Prioritarios y Medio prioritarios; el resto en el link).

Probar en local (no manda nada ni toca la base):
```
node dev/probar_resumen.mjs        # pruebas de la lógica
node dev/servidor_resumen.mjs      # http://localhost:8768 (mensaje + página de la lista)
node dev/enviar_prueba.mjs         # manda UN WhatsApp real de prueba (usa CALLMEBOT_* del .env)
```

## 1. Secretos de la función (solo con confirmación de Pablo)
Requiere `SUPABASE_ACCESS_TOKEN` en `.env` (supabase.com → Account → Access Tokens).
```
npx supabase secrets set --project-ref uzqkdeijzqyruqscyivb \
  CALLMEBOT_PHONE=... CALLMEBOT_APIKEY=... \
  LINK_SECRET=<aleatorio largo> CRON_SECRET=<aleatorio largo> \
  APP_URL=https://<dominio de la app> PEND_USER_ID=<uuid de Pablo>
```

## 2. Desplegar la función
```
npx supabase functions deploy pendientes-whatsapp --remote=uzqkdeijzqyruqscyivb --no-verify-jwt --use-api --yes
```
Probar el envío a mano:
`curl -X POST -H "x-cron-secret: <CRON_SECRET>" "https://uzqkdeijzqyruqscyivb.supabase.co/functions/v1/pendientes-whatsapp?accion=enviar&grupo=personal&forzar=1"`

## 3. Programar (SQL Editor de Supabase)
```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Dos mensajes separados para que CallMeBot no los junte (y no pasen de ~725 caracteres)
select cron.schedule(
  'resumen-pendientes-personal',
  '0 11 * * 1-6',            -- lun a sáb 8:00 Argentina
  $$
  select net.http_post(
    url := 'https://uzqkdeijzqyruqscyivb.supabase.co/functions/v1/pendientes-whatsapp?accion=enviar&grupo=personal',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);
select cron.schedule(
  'resumen-pendientes-laboral',
  '30 11 * * 1-6',            -- lun a sáb 8:30 Argentina
  $$
  select net.http_post(
    url := 'https://uzqkdeijzqyruqscyivb.supabase.co/functions/v1/pendientes-whatsapp?accion=enviar&grupo=laboral',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', '<CRON_SECRET>'),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);
-- Ver ejecuciones: select * from cron.job_run_details order by start_time desc limit 10;
-- Quitarlos:       select cron.unschedule('resumen-pendientes-personal'); select cron.unschedule('resumen-pendientes-laboral');
```

## 4. Subir la app
`hecho.html`, `vercel.json`, `.vercelignore` y `sw.js` (con la versión nueva en los 4 lugares de siempre).
