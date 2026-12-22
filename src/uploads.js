// Subida de PDFs fuera del chat.
//
// Pasar un PDF como base64 dentro de una llamada a una herramienta es frágil:
// un escrito de unas páginas ya son decenas de miles de caracteres y basta un
// corte para romper el archivo. En cambio, la herramienta preparar_subida
// devuelve un enlace de un solo uso. El usuario abre ese enlace y elige el PDF
// (o un programa lo envía con un POST binario). El archivo queda en memoria
// con un id y crear_borrador lo toma por ese id y lo borra al usarlo.

import crypto from "node:crypto";
import { MAX_PDF_BYTES } from "./pjn.js";

const TTL_MS = 2 * 60 * 60 * 1000; // 2 horas
const MAX_PENDIENTES = 50;

// id -> { creado, expira, nota, archivo?: { buffer, nombre, subido } }
const subidas = new Map();

function limpiar() {
  const ahora = Date.now();
  for (const [id, s] of subidas) if (s.expira < ahora) subidas.delete(id);
}

export function crearSubida(nota = "") {
  limpiar();
  if (subidas.size >= MAX_PENDIENTES) {
    // descarta la más vieja
    const [primero] = subidas.keys();
    subidas.delete(primero);
  }
  const id = crypto.randomBytes(18).toString("base64url");
  subidas.set(id, { creado: Date.now(), expira: Date.now() + TTL_MS, nota });
  return id;
}

export function estadoSubida(id) {
  limpiar();
  const s = subidas.get(id);
  if (!s) return null;
  return s.archivo
    ? { subido: true, nombre: s.archivo.nombre, kb: Math.round(s.archivo.buffer.length / 1024), nota: s.nota }
    : { subido: false, nota: s.nota };
}

export function guardarArchivo(id, buffer, nombre) {
  limpiar();
  const s = subidas.get(id);
  if (!s) return { error: "El enlace venció o no existe. Pedile a Claude uno nuevo.", status: 404 };
  if (s.archivo) return { error: "Este enlace ya se usó. Pedile a Claude uno nuevo.", status: 409 };
  if (!buffer?.length) return { error: "No llegó ningún archivo.", status: 400 };
  if (buffer.length > MAX_PDF_BYTES) return { error: "El PDF supera los 20 MB que acepta el PJN.", status: 413 };
  if (buffer.subarray(0, 5).toString() !== "%PDF-") return { error: "El archivo no es un PDF.", status: 415 };
  const limpio = String(nombre || "escrito.pdf").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(0, 150);
  s.archivo = { buffer, nombre: limpio.toLowerCase().endsWith(".pdf") ? limpio : `${limpio}.pdf`, subido: Date.now() };
  return { ok: true, kb: Math.round(buffer.length / 1024), nombre: s.archivo.nombre };
}

/** Devuelve el archivo subido (sin borrarlo). */
export function obtenerArchivo(id) {
  limpiar();
  return subidas.get(id)?.archivo ?? null;
}

export function borrarSubida(id) {
  subidas.delete(id);
}

export function paginaSubida(id, nota) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Subir escrito PDF</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:48px auto;padding:0 20px;color:#1f2328}
h1{font-size:22px} .box{border:2px dashed #8c959f;border-radius:10px;padding:28px;text-align:center}
button{font-size:16px;padding:10px 18px;border-radius:8px;border:0;background:#1f6feb;color:#fff;cursor:pointer}
button:disabled{background:#8c959f} #msg{margin-top:18px;font-size:15px} .ok{color:#1a7f37} .err{color:#cf222e}
small{color:#57606a}
</style></head><body>
<h1>Subir escrito PDF</h1>
${nota ? `<p>${esc(nota)}</p>` : ""}
<p>Elegí el PDF. Queda guardado de forma temporal para que Claude lo cargue como <b>borrador</b> en el Sistema de Escritos del PJN. Claude no puede presentarlo: después lo revisás y lo presentás vos desde "Mis borradores".</p>
<div class="box"><input type="file" id="f" accept="application/pdf,.pdf"><br><br>
<button id="b">Subir</button></div>
<div id="msg"></div>
<p><small>Enlace de un solo uso. Vence a las 2 horas. Máximo 20 MB.</small></p>
<script>
const b=document.getElementById('b'),f=document.getElementById('f'),m=document.getElementById('msg');
b.onclick=async()=>{const file=f.files[0];if(!file){m.className='err';m.textContent='Elegí un PDF primero.';return}
b.disabled=true;m.className='';m.textContent='Subiendo…';
try{const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/pdf','X-Filename':encodeURIComponent(file.name)},body:file});
const j=await r.json();if(!r.ok)throw new Error(j.error||('Error '+r.status));
m.className='ok';m.textContent='Listo: '+j.nombre+' ('+j.kb+' KB). Volvé al chat y avisale a Claude que ya lo subiste.';}
catch(e){m.className='err';m.textContent=e.message;b.disabled=false}};
</script></body></html>`;
}
