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
// CallMeBot corta los mensajes de más de ~725 caracteres (comprobado el 11/12/2026).
// El link va arriba y la lista se recorta antes de ese límite, con margen.
export const LARGO_MAXIMO = 650;

// Solo entran al mensaje las secciones Prioritarios y Medio prioritarios (no Bajo ni las personalizadas).
export function esPrioritariaOMedia(nombre) {
  const n = String(nombre || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return /^prioritari/.test(n) || /^medi/.test(n);
}

export const TITULOS_GRUPO = { personal: '👤 *Pendientes personales', laboral: '💼 *Pendientes laborales' };

// "• primera línea" y cada línea extra con guion, para que se vea que es parte de la tarea
export function lineaTarea(texto) {
  const [primera, ...resto] = String(texto || '').split('\n').map(l => l.trim()).filter(Boolean);
  return ['• ' + (primera || ''), ...resto.map(l => '   - ' + l)].join('\n');
}

// Un mensaje por grupo ('personal' | 'laboral').
// Devuelve null si el grupo no tiene tareas prioritarias o medias sin hacer (no se manda nada).
export function armarMensaje(data, fecha, link, grupo) {
  const secs = data.secciones.filter(s => s.grupo === grupo && esPrioritariaOMedia(s.nombre));
  const n = secs.reduce((t, s) => t + s.items.filter(i => !i.hecho).length, 0);
  if (!n) return null;
  const total = data.secciones.filter(s => s.grupo === grupo).reduce((t, s) => t + s.items.filter(i => !i.hecho).length, 0);
  const resto = total - n;
  const cabecera = [
    `${TITULOS_GRUPO[grupo]} – ${fecha.texto}*`,
    `Prioritarias y medias: ${n}` + (resto ? ` · Otras: ${resto}` : ''),
    '✅ Ver todas: ' + link
  ].join('\n');

  // Cuerpo: el título de cada sección se agrega recién cuando entra su primera tarea
  const cuerpo = [];
  let largo = cabecera.length, omitidas = 0;
  const reserva = 45; // lugar para la línea "…y N tareas más"
  secs.forEach(s => {
    let puesta = false;
    s.items.filter(i => !i.hecho).forEach(i => {
      const lineas = puesta ? [] : ['', `*${String(s.nombre || '').trim()}*`];
      lineas.push(lineaTarea(i.texto));
      const extra = lineas.reduce((t, l) => t + l.length + 1, 0);
      if (omitidas || largo + extra > LARGO_MAXIMO - reserva) { omitidas++; return; }
      cuerpo.push(...lineas); largo += extra; puesta = true;
    });
  });
  if (omitidas) cuerpo.push('', `_…y ${omitidas} tarea${omitidas === 1 ? '' : 's'} más en el link._`);
  return cabecera + '\n' + cuerpo.join('\n');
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
