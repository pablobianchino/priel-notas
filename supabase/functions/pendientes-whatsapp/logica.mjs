// Lógica del resumen diario de Pendientes por WhatsApp.
// Sin dependencias: la usa la función de Supabase (Deno) y las pruebas locales (Node).

export const VALIDEZ_DIAS = 7;
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const GRUPOS = [['personal', '👤 *PERSONALES*'], ['laboral', '💼 *LABORALES*']];
const MS_DIA = 86400000;

// ---------- Fechas (Argentina, UTC-3 todo el año) ----------
export function fechaArgentina(ahora = new Date()) {
  const d = new Date(ahora.getTime() - 3 * 3600000);
  return {
    numeroDia: Math.floor(d.getTime() / MS_DIA),        // días desde 1970 (hora argentina)
    diaSemana: d.getUTCDay(),                          // 0 = domingo
    texto: `${DIAS[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`
  };
}

// ---------- Datos de Pendientes ----------
export function parsePend(texto) {
  try {
    const d = JSON.parse(texto);
    if (!d || d.__tipo !== 'pendientes' || !Array.isArray(d.secciones)) return null;
    d.secciones.forEach(s => {
      if (s.grupo !== 'laboral') s.grupo = 'personal';   // igual que normalizarPend() en la app
      if (!Array.isArray(s.items)) s.items = [];
    });
    return d;
  } catch (e) { return null; }
}

export function contarPendientes(data) {
  let n = 0;
  data.secciones.forEach(s => s.items.forEach(i => { if (!i.hecho) n++; }));
  return n;
}

// Lo que ve la página de la lista (sin datos internos)
export function listaPublica(data) {
  return {
    pendientes: contarPendientes(data),
    grupos: GRUPOS.map(([g]) => ({
      grupo: g,
      secciones: data.secciones
        .filter(s => s.grupo === g && s.items.length)
        .map(s => ({ nombre: s.nombre, items: s.items.map(i => ({ id: i.id, texto: i.texto, hecho: !!i.hecho })) }))
    })).filter(g => g.secciones.length)
  };
}

export function marcarItem(data, id, hecho) {
  for (const s of data.secciones) {
    const it = s.items.find(i => i.id === id);
    if (it) { it.hecho = !!hecho; return true; }
  }
  return false;
}

// ---------- Mensaje ----------
// Devuelve null si no hay nada pendiente (no se manda nada).
export function armarMensaje(data, fecha, link) {
  const n = contarPendientes(data);
  if (!n) return null;
  const L = [`📋 *Pendientes – ${fecha.texto}*`, `Tenés ${n} tarea${n === 1 ? '' : 's'} sin hacer.`, ''];
  GRUPOS.forEach(([g, titulo]) => {
    const secs = data.secciones.filter(s => s.grupo === g && s.items.some(i => !i.hecho));
    if (!secs.length) return;
    L.push(titulo);
    secs.forEach(s => {
      L.push(`*${String(s.nombre || '').trim() || 'Sin nombre'}*`);
      s.items.filter(i => !i.hecho).forEach(i => {
        L.push('• ' + String(i.texto || '').trim().split('\n').join('\n   '));
      });
    });
    L.push('');
  });
  L.push('✅ Marcar hechas: ' + link);
  return L.join('\n');
}

// ---------- Token del link (firmado, sin tabla) ----------
// Formato: 3 caracteres con el día de emisión (base 36) + 12 de firma HMAC-SHA256.
async function firma(secreto, texto) {
  const clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(secreto), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', clave, new TextEncoder().encode('pend:' + texto)));
  let b = ''; bytes.forEach(x => { b += String.fromCharCode(x); });
  return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '').slice(0, 12);
}

export async function crearToken(secreto, numeroDia) {
  const dia = numeroDia.toString(36).padStart(3, '0');
  return dia + await firma(secreto, dia);
}

// { ok: true } | { ok: false, motivo: 'invalido' | 'vencido' }
export async function verificarToken(secreto, token, numeroDiaHoy) {
  if (typeof token !== 'string' || !/^[0-9a-z]{3}[A-Za-z0-9_-]{12}$/.test(token)) return { ok: false, motivo: 'invalido' };
  const dia = token.slice(0, 3), esperado = await firma(secreto, dia), recibido = token.slice(3);
  let dif = 0; for (let i = 0; i < 12; i++) dif |= esperado.charCodeAt(i) ^ recibido.charCodeAt(i);
  if (dif) return { ok: false, motivo: 'invalido' };
  const edad = numeroDiaHoy - parseInt(dia, 36);
  if (edad < 0 || edad > VALIDEZ_DIAS) return { ok: false, motivo: 'vencido' };
  return { ok: true };
}
