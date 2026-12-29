// Dejar nota: el abogado marca las causas en una página y solo en esas se deja.
//
// Dejar nota queda asentado en el expediente, así que Claude no tiene ninguna
// herramienta que lo haga. preparar_notas arma la lista y devuelve un enlace;
// la única forma de dejar notas es marcar causas y confirmar en esa página.

import crypto from "node:crypto";
import { z } from "zod";
import { CAMARAS } from "./consultas.js";
import { diaBsAs, motivoSinNota } from "./dias.js";
import { idDeCausa } from "./lectura.js";

const TTL_MS = 2 * 60 * 60 * 1000; // 2 horas
const MAX_LISTAS = 20;
const MAX_DETALLE = 15; // causas con movimientos a la vista en la página
const MAX_FALLAS = 3; // seguidas: el problema no es de una causa

// id → { creada, dia, causas, estado: "pendiente" | "en_curso" | "terminado", marcadas }
// En cada causa, `nota_hoy` es true o false si se comprobó en el expediente, y
// `sin_verificar` dice por qué no se pudo. Sin ninguno de los dos, falta mirarla.
const listas = new Map();

function limpiar() {
  const ahora = Date.now();
  for (const [id, l] of listas) if (l.creada + TTL_MS < ahora && l.estado !== "en_curso") listas.delete(id);
}

export function crearListaNotas(causas) {
  limpiar();
  if (listas.size >= MAX_LISTAS) listas.delete(listas.keys().next().value);
  const id = crypto.randomBytes(24).toString("base64url");
  listas.set(id, { creada: Date.now(), dia: diaBsAs(Date.now()), causas, estado: "pendiente", marcadas: [] });
  return id;
}

export function listaNotas(id) {
  limpiar();
  return listas.get(id) ?? null;
}

export function resultadoNotas(id) {
  const l = listaNotas(id);
  if (!l) return null;
  return {
    estado: l.estado,
    verificacion: verificacionNotas(id),
    marcadas: l.marcadas.map((c) => ({ expediente: c.expediente, caratula: c.caratula, resultado: c.resultado, ...(c.hora ? { hora: c.hora } : {}), ...(c.motivo ? { motivo: c.motivo } : {}) })),
  };
}

/** Si cada causa de la lista ya tiene nota propia de hoy, en el orden de la lista. */
export function verificacionNotas(id) {
  return listaNotas(id)?.causas.map((c) => (c.nota_hoy === undefined ? (c.sin_verificar ? "no_se_pudo" : "falta") : c.nota_hoy ? "con_nota" : "sin_nota")) ?? [];
}

/** Lee una causa para saber si ya tiene nota propia de hoy. */
async function verificar(c, { pjn, consultas, desde, hoy }) {
  try {
    c.idExpediente ??= await idDeCausa(pjn, c.expediente);
    if (!c.idExpediente || c.idCamara === undefined) {
      c.sin_verificar = "no pude identificar la causa";
      return null;
    }
    const d = await consultas.leerCausa({ idCamara: c.idCamara, idExpediente: c.idExpediente, desde });
    c.ultima_nota_propia = d.notas_propias[0]?.fecha ?? null;
    c.nota_hoy = d.notas_propias.some((n) => n.fecha === hoy);
    return d;
  } catch (err) {
    c.sin_verificar = err?.message || String(err);
    return null;
  }
}

/** Verifica las causas que faltan mientras el usuario mira la lista. Se corta cuando empieza a dejar notas. */
export async function verificarResto(id, { pjn, consultas }) {
  const l = listaNotas(id);
  let fallas = 0;
  for (const c of l?.causas ?? []) {
    if (l.estado !== "pendiente" || l.dia !== diaBsAs(Date.now()) || !listas.has(id)) return;
    if (c.nota_hoy !== undefined || c.sin_verificar) continue;
    if (fallas >= MAX_FALLAS) {
      c.sin_verificar = "se cortó la verificación porque fallaron varias causas seguidas";
      continue;
    }
    await verificar(c, { pjn, consultas, desde: l.dia, hoy: l.dia });
    fallas = c.sin_verificar ? fallas + 1 : 0;
  }
}

/** Empieza a dejar nota en las causas marcadas. Cada lista se usa una sola vez. */
export function iniciarNotas(id, marcadas, { pjn, consultas }) {
  const l = listaNotas(id);
  if (!l) return { error: "El enlace venció o no existe. Pedile a Claude uno nuevo.", status: 404 };
  if (l.estado !== "pendiente") return { error: "Esta lista ya se usó. Pedile a Claude una nueva.", status: 409 };
  const motivo = motivoSinNota();
  if (motivo) return { error: motivo, status: 409 };
  if (l.dia !== diaBsAs(Date.now())) return { error: "La lista es de otro día. Pedile a Claude una nueva.", status: 409 };
  const validas =
    Array.isArray(marcadas) && marcadas.length > 0 && new Set(marcadas).size === marcadas.length && marcadas.every((i) => Number.isInteger(i) && l.causas[i]);
  if (!validas) return { error: "Marcá al menos una causa de la lista.", status: 400 };

  l.estado = "en_curso";
  l.marcadas = marcadas.map((i) => ({ ...l.causas[i], resultado: "en_espera" }));
  l.trabajo = (async () => {
    let frenar = false;
    let fallas = 0;
    for (const c of l.marcadas) {
      // Si pasó la medianoche en el medio, tampoco se sigue.
      if (frenar || l.dia !== diaBsAs(Date.now())) {
        c.resultado = "no_intentada";
        continue;
      }
      c.resultado = "en_curso";
      try {
        c.idExpediente ??= await idDeCausa(pjn, c.expediente);
        // Sin el id no se podría comprobar que la nota quedó, así que no se deja.
        if (!c.idExpediente || c.idCamara === undefined) {
          c.resultado = "no_identificada";
          continue;
        }
        const r = await consultas.dejarNota({
          expediente: c.expediente,
          caratula: c.caratula,
          idCamara: c.idCamara,
          idExpediente: c.idExpediente,
          hoy: l.dia,
        });
        Object.assign(c, r);
        fallas = 0;
      } catch (err) {
        // Falló antes de confirmar: no quedó nota y se puede seguir con las demás.
        c.resultado = "no_dejada";
        c.motivo = err?.message || String(err);
        fallas++;
      }
      // Si el PJN la rechazó o no se pudo comprobar, no se sigue con las demás.
      frenar = ["rechazada", "sin_confirmar"].includes(c.resultado) || fallas >= MAX_FALLAS;
    }
    l.estado = "terminado";
  })();
  return { ok: true, cantidad: marcadas.length };
}

/** El estado de la lista para Claude, con las causas por su número. */
function estadoNotas(id) {
  const r = resultadoNotas(id);
  if (!r) return null;
  const { causas } = listaNotas(id);
  const de = (x) => causas.filter((_, i) => r.verificacion[i] === x);
  return {
    ...r,
    verificacion: {
      con_nota_hoy: de("con_nota").map((c) => c.expediente),
      sin_nota_hoy: de("sin_nota").map((c) => c.expediente),
      falta_verificar: de("falta").map((c) => c.expediente),
      no_se_pudo: de("no_se_pudo").map((c) => ({ expediente: c.expediente, motivo: c.sin_verificar })),
    },
  };
}

export function registrarNotas(server, { pjn, consultas, baseUrl, ok, wrap }) {
  server.registerTool(
    "preparar_notas",
    {
      title: "Preparar lista para dejar nota",
      description:
        "Solo martes y viernes que no sean feriado ni inhábiles judiciales. Trae las causas en las que el PJN permite dejar nota en este momento y arma una página para que el usuario marque en cuáles dejarla. " +
        "NO deja ninguna nota: eso pasa solo cuando el usuario marca y confirma en el enlace. Mostrale un resumen y el enlace; " +
        "no abras ni completes esa página por él. En cada causa, nota_hoy dice si ya tiene nota suya de hoy; las que no lo traen se siguen verificando " +
        "unos minutos y se ven en la página y en estado_notas. No digas que una causa no tiene nota si no está verificada. El enlace sirve una vez, durante 2 horas y solo en el día. Después consultá estado_notas.",
      inputSchema: {
        dias: z.number().int().min(1).max(60).optional().describe("Días hacia atrás de movimientos a mostrar en cada causa. Default 7."),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ dias = 7 }) => {
      const motivo = motivoSinNota();
      if (motivo) return ok(motivo);
      const { causas, completo } = await consultas.causasParaNota();
      if (!causas.length) return ok("El PJN no muestra ninguna causa habilitada para dejar nota en este momento.");
      causas.sort((a, b) => ((a.ultima_actuacion || "") < (b.ultima_actuacion || "") ? 1 : -1));
      const desde = diaBsAs(Date.now() - dias * 86400000);
      const hoy = diaBsAs(Date.now());
      let detalladas = 0;
      let fallas = 0;
      for (const c of causas) {
        c.idCamara = CAMARAS[c.expediente.slice(0, 3)];
        if (!c.ultima_actuacion || c.ultima_actuacion < desde || detalladas >= MAX_DETALLE) continue;
        detalladas++;
        if (fallas >= MAX_FALLAS) continue;
        const d = await verificar(c, { pjn, consultas, desde, hoy });
        if (d) c.movimientos = d.actuaciones.map(({ fecha, tipo, detalle }) => ({ fecha, tipo, detalle }));
        fallas = d ? 0 : fallas + 1;
      }
      const id = crearListaNotas(causas);
      const v = verificacionNotas(id);
      const cuantas = (x) => v.filter((y) => y === x).length;
      const verificacion = { con_nota_hoy: cuantas("con_nota"), sin_nota_hoy: cuantas("sin_nota"), falta_verificar: cuantas("falta"), no_se_pudo: cuantas("no_se_pudo") };
      verificarResto(id, { pjn, consultas }).catch(() => {});
      return ok({
        lista_id: id,
        enlace: `${baseUrl}/notas/${id}`,
        habilitadas: causas.length,
        verificacion,
        ...(completo ? {} : { aviso: "La lista del PJN quedó incompleta." }),
        causas: causas.map(({ idCamara, idExpediente, ...c }) => c),
        siguiente_paso: "Pasale el enlace al usuario para que marque las causas y confirme. Todavía no se dejó ninguna nota.",
      });
    }),
  );

  server.registerTool(
    "estado_notas",
    {
      title: "Ver el resultado de las notas",
      description:
        "Muestra qué causas marcó el usuario y si quedó la nota en cada una, comprobado en el expediente. " +
        "También qué causas de la lista ya tienen nota suya de hoy, cuáles no, cuáles faltan verificar y cuáles no se pudieron verificar. " +
        "dejada = verificada; ya_tenia = ya había una nota suya de hoy; no_habilitada = el PJN ya no la permite; rechazada = el PJN no la aceptó; " +
        "no_dejada = falló antes de confirmar y no quedó nota; sin_confirmar = hay que revisarla en el portal; no_identificada = no se dejó, hay que hacerlo en el portal; no_intentada = se frenó antes por un problema o por el cambio de día.",
      inputSchema: { lista_id: z.string() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ lista_id }) => ok(estadoNotas(lista_id) ?? "La lista venció, no existe o el servidor se reinició. Si se habían marcado causas, comprobalas con leer_expediente (notas_propias).")),
  );
}

export function paginaNotas(lista, nonce, verificacionInicial = []) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const dia = (f) => (f ? f.split("-").reverse().join("/") : "sin fecha");
  const fila = (c, i) => {
    const movs = (c.movimientos || []).map((m) => `<li>${esc(dia(m.fecha))} · ${esc(m.tipo)}: ${esc(m.detalle)}</li>`).join("");
    return `<label class="c"><input type="checkbox" value="${i}">
<span><b>${esc(c.expediente)}</b> ${esc(c.caratula)}<br><small>${esc(c.dependencia)} · ${esc(c.situacion)} · Última actuación: ${esc(dia(c.ultima_actuacion))}${
      c.ultima_nota_propia ? ` · Tu última nota: ${esc(dia(c.ultima_nota_propia))}` : ""
    } · <b class="v"></b></small>${movs ? `<ul>${movs}</ul>` : ""}</span></label>`;
  };
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Dejar nota</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:820px;margin:32px auto 120px;padding:0 20px;color:#1f2328;background:#fff}
h1{font-size:22px} .c{display:flex;gap:12px;padding:12px;border-bottom:1px solid #d0d7de;cursor:pointer} .c.no{cursor:default;color:#57606a}
input{width:20px;height:20px;flex:none;margin-top:2px} small,li{color:#57606a;font-size:14px} ul{margin:6px 0 0;padding-left:18px}
.c[hidden]{display:none}
.pie{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #d0d7de;padding:14px 20px;text-align:center}
button{font-size:16px;padding:10px 18px;border-radius:8px;border:0;background:#1f6feb;color:#fff;cursor:pointer}
button:disabled{background:#8c959f;cursor:default} #volver{background:#57606a;margin-left:8px} [hidden]{display:none}
</style></head><body>
<h1>¿En qué causas dejás nota?</h1>
<p>Son las que el PJN habilita en este momento. La nota se deja a tu nombre solo en las que marques, y queda asentada en el expediente.</p>
<p>Si la Corte dispuso un asueto para hoy, no confirmes: el conector puede no saberlo.</p>
<p><label><input type="checkbox" id="solo" checked> Ocultar las causas que ya tienen nota tuya de hoy</label><br><small id="cuenta"></small></p>
<div id="lista">${lista.causas.map(fila).join("\n")}</div>
<div id="res" role="status"></div>
<div class="pie"><button id="b" disabled>Marcá al menos una causa</button><button id="volver" hidden>Volver</button></div>
<script nonce="${nonce}">
const b=document.getElementById('b'),v=document.getElementById('volver'),res=document.getElementById('res'),lista=document.getElementById('lista');
const solo=document.getElementById('solo'),cuenta=document.getElementById('cuenta');
const cajas=[...lista.querySelectorAll('input[type=checkbox]')];let confirmar=false;
const marcadas=()=>cajas.filter(c=>c.checked&&!c.disabled).map(c=>Number(c.value));
const causas=n=>n===1?'1 causa':n+' causas';
function pintar(){const n=marcadas().length;b.disabled=!n;v.hidden=!confirmar;
b.textContent=!n?'Marcá al menos una causa':confirmar?'Confirmar: dejar nota en '+causas(n):'Dejar nota en '+causas(n)}
lista.onchange=()=>{confirmar=false;pintar()};v.onclick=()=>{confirmar=false;pintar()};
let ver=${JSON.stringify(verificacionInicial)};
const V={con_nota:'Ya dejaste nota hoy',sin_nota:'Sin nota tuya de hoy',falta:'Verificando si ya tiene nota tuya de hoy…',no_se_pudo:'No pude verificar si ya tiene nota tuya de hoy'};
function mostrarVer(){cajas.forEach((c,i)=>{const f=c.closest('.c'),ya=ver[i]==='con_nota';f.querySelector('.v').textContent=V[ver[i]]||'';
if(ya&&c.checked){c.checked=false;confirmar=false}c.disabled=ya;f.classList.toggle('no',ya);f.hidden=ya&&solo.checked});
const n=x=>ver.filter(y=>y===x).length;cuenta.textContent=n('sin_nota')+' sin nota de hoy, '+n('con_nota')+' con nota de hoy, '+n('falta')+' por verificar, '+n('no_se_pudo')+' que no pude verificar.';pintar()}
solo.onchange=mostrarVer;
async function verificar(){while(!lista.hidden&&ver.includes('falta')){await new Promise(r=>setTimeout(r,3000));if(lista.hidden)return;
try{const r=await fetch(location.pathname+'/estado');if(r.status===404){ver=ver.map(x=>x==='falta'?'no_se_pudo':x);mostrarVer();return}if(r.ok){const j=await r.json();if(j.estado==='pendiente'){ver=j.verificacion;mostrarVer()}}}catch{}}}
const T={en_espera:'En espera',en_curso:'Dejando nota…',dejada:'Nota dejada y comprobada',ya_tenia:'Ya tenía una nota tuya de hoy',no_habilitada:'El PJN ya no permite dejar nota',rechazada:'El PJN no la aceptó',sin_confirmar:'No pude comprobarla: revisala en el portal',no_dejada:'No quedó nota',no_identificada:'No la dejé porque no pude identificar la causa: hacelo desde el portal',no_intentada:'No se intentó'};
function mostrar(j){res.replaceChildren(...j.marcadas.map(c=>{const p=document.createElement('p'),s=document.createElement('b');s.textContent=c.expediente;p.append(s,' '+c.caratula+': '+(T[c.resultado]||c.resultado)+(c.hora?' ('+c.hora+')':'')+(c.motivo?'. '+c.motivo:''));return p}))}
async function seguir(){lista.hidden=true;b.hidden=true;v.hidden=true;let fallas=0;
for(;;){try{const r=await fetch(location.pathname+'/estado');if(!r.ok)throw 0;const j=await r.json();fallas=0;mostrar(j);if(j.estado==='terminado'){const p=document.createElement('p');p.textContent='Terminado. Podés cerrar esta página.';res.append(p);return}}
catch{if(++fallas>5){res.textContent='Perdí la conexión. Revisá en el portal qué notas quedaron.';return}}
await new Promise(r=>setTimeout(r,2000))}}
b.onclick=async()=>{if(!confirmar){confirmar=true;pintar();return}
b.disabled=true;const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({marcadas:marcadas()})}).catch(()=>null);
if(r&&r.ok)return seguir();const j=r?await r.json().catch(()=>({})):{};
if(!r)return seguir();res.textContent=j.error||'No se pudo.'};
mostrarVer();${lista.estado === "pendiente" ? "verificar();" : "seguir();"}
</script></body></html>`;
}
