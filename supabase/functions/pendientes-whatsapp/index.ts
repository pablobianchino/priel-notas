// Función de Supabase: resumen diario de Pendientes por WhatsApp (CallMeBot) + API de la página /h/<token>.
//
//   POST ?accion=enviar&grupo=personal|laboral  (header x-cron-secret)
//        -> manda el resumen de ese grupo (pg_cron lun–sáb: personal 8:00, laboral 8:30)
//   GET  ?t=<token>                               -> lista de tareas para la página
//   POST { t, id, hecho }                         -> marca/desmarca una tarea y devuelve la lista
//
// Secretos (supabase secrets set ...):
//   CALLMEBOT_PHONE, CALLMEBOT_APIKEY, LINK_SECRET, CRON_SECRET, APP_URL, PEND_USER_ID (opcional)
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los pone Supabase solo.
// Se despliega con --no-verify-jwt: la seguridad está en el token firmado y en CRON_SECRET.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  armarMensaje, crearToken, verificarToken, fechaArgentina,
  parsePend, listaPublica, marcarItem
} from './logica.mjs';

const env = (k: string) => Deno.env.get(k) ?? '';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, x-cron-secret'
};
const json = (cuerpo: unknown, status = 200) =>
  new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });

const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });

// La misma fila que usa la app: la nota de Pendientes más antigua
async function cargarFila() {
  let q = sb.from('notas').select('id, texto, created_at')
    .like('texto', '{"__tipo":"pendientes"%')
    .order('created_at', { ascending: true }).limit(1);
  if (env('PEND_USER_ID')) q = q.eq('user_id', env('PEND_USER_ID'));
  const { data, error } = await q;
  if (error) throw new Error('No se pudo leer Pendientes: ' + error.message);
  if (!data?.length) return null;
  const pend = parsePend(data[0].texto);
  return pend ? { id: data[0].id, pend } : null;
}

async function enviar(forzar: boolean, grupo: string) {
  if (grupo !== 'personal' && grupo !== 'laboral') return { enviado: false, motivo: 'grupo inválido' };
  const hoy = fechaArgentina();
  if (hoy.diaSemana === 0 && !forzar) return { enviado: false, motivo: 'domingo' };
  const fila = await cargarFila();
  if (!fila) return { enviado: false, motivo: 'sin fila de Pendientes' };

  const token = await crearToken(env('LINK_SECRET'), hoy.numeroDia);
  const link = env('APP_URL').replace(/\/+$/, '') + '/h/' + token;
  const texto = armarMensaje(fila.pend, hoy, link, grupo);
  if (!texto) return { enviado: false, motivo: 'sin prioritarias ni medias' };

  const url = 'https://api.callmebot.com/whatsapp.php?phone=' + encodeURIComponent(env('CALLMEBOT_PHONE')) +
    '&text=' + encodeURIComponent(texto) + '&apikey=' + encodeURIComponent(env('CALLMEBOT_APIKEY'));
  const r = await fetch(url);
  const crudo = await r.text();
  // Solo el estado: la respuesta de CallMeBot repite el número y el texto del mensaje
  const respuesta = /Message queued/i.test(crudo) ? 'Message queued' : /apikey is invalid/i.test(crudo) ? 'APIKey inválida' : 'respuesta sin estado reconocible';
  console.log('CallMeBot', r.status, respuesta);
  return { enviado: r.ok && respuesta === 'Message queued', status: r.status, respuesta, caracteres: texto.length };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  try {
    // 1) Envío diario (pg_cron)
    if (url.searchParams.get('accion') === 'enviar') {
      if (!env('CRON_SECRET') || req.headers.get('x-cron-secret') !== env('CRON_SECRET')) return json({ error: 'no autorizado' }, 401);
      return json(await enviar(url.searchParams.get('forzar') === '1', url.searchParams.get('grupo') ?? ''));
    }

    // 2) Página de la lista
    const cuerpo = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const token = req.method === 'POST' ? cuerpo.t : url.searchParams.get('t');
    const v = await verificarToken(env('LINK_SECRET'), token, fechaArgentina().numeroDia);
    if (!v.ok) return json({ error: v.motivo }, 403);

    const fila = await cargarFila();
    if (!fila) return json({ error: 'sin fila de Pendientes' }, 404);

    if (req.method === 'POST') {
      if (typeof cuerpo.id !== 'string' || !marcarItem(fila.pend, cuerpo.id, cuerpo.hecho)) return json({ error: 'tarea no encontrada' }, 404);
      const { error } = await sb.from('notas').update({ texto: JSON.stringify(fila.pend) }).eq('id', fila.id);
      if (error) return json({ error: 'no se pudo guardar' }, 500);
    }
    return json(listaPublica(fila.pend));
  } catch (e) {
    console.error(e);
    return json({ error: 'error interno' }, 500);
  }
});
