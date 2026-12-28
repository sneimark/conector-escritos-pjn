// Pruebas de la lectura con un PJN simulado. Todos los datos son inventados.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ConsultasClient, fechaIso, partesExpediente } from "../src/consultas.js";
import { claveCausa } from "../src/lectura.js";
import { buildServer } from "../src/tools.js";

const VS = (v) => `<input type="hidden" name="javax.faces.ViewState" value="${v}">`;

const filaLista = ([exp, fecha]) =>
  `<tr><td>${exp}</td><td>JUZGADO CIVIL 1</td><td>PEREZ C/ GOMEZ</td><td>EN LETRA</td><td>${fecha}</td><td><a onclick="x">ver</a></td><td></td></tr>`;
const tablaLista = (filas, pags) =>
  `<table id="t:f:j_1:dataTable">${filas.map(filaLista).join("")}</table>
   <ul class="pagination">${pags.map((n) => `<li><a id="t:f:p:${n}" onclick="RichFaces.ajax()">${n}</a></li>`).join("")}</ul>`;
const paginaLista = (filas, pags) => `<html><title>Sistema de Consultas Web</title>
  <form id="a:order_by_form" action="${"/scw/consultaListaRelacionados.seam"}"><input type="hidden" name="a:order_by_form" value="a:order_by_form">
   <select name="a:order_by_form:camara"><option value="">Ordenar</option><option value="FECHA">FECHA</option></select>
   <a onclick="jsf.util.chain(this,event,'PF(\\'dialog\\').show();','mojarra.jsfcljs(document.getElementById(\\'a:order_by_form\\'),{\\'a:order_by_form:j_9\\':\\'a:order_by_form:j_9\\'},\\'\\')');return false">Ordenar</a>${VS("v1")}</form>
  <form id="t:f_tablaConsultaForm" action="/scw/consultaListaRelacionados.seam"><input type="hidden" name="t:f" value="t:f">${tablaLista(filas, pags)}${VS("v1")}</form></html>`;

const act = (fecha, tipo, detalle, doc) => `<tr><td><div>${doc ? `<a href="/scw/viewer.seam?id=${encodeURIComponent(doc[1])}&amp;tipoDoc=${doc[0]}&amp;download=true">Descargar</a>` : ""}</div></td>
  <td><span class="sr-only">Oficina:</span> 050</td><td><span class="sr-only">Fecha:</span><span>${fecha}</span></td>
  <td><span class="sr-only">Tipo actuacion:</span><span>${tipo}</span></td><td><span class="sr-only">Detalle:</span><span>${detalle}</span></td><td>10 / 11</td></tr>`;
const tablaAct = (filas, pags) => `<table id="expediente:action-table"><tr><th>OFICINA</th></tr>${filas}</table>
  <div id="expediente:j:divPagesAct">${pags.map((n) => `<a id="expediente:p:${n}">${n}</a>`).join("")}</div>`;
const paginaCausa = `<html><form id="expediente" action="/scw/expediente.seam">COM 001234/2025
  <span id="expediente:j:detailCover">PEREZ C/ GOMEZ</span><span id="expediente:j:detailDependencia">JUZGADO 1</span><span id="expediente:j:detailSituation">EN LETRA</span>
  <input type="checkbox" name="todos" checked><input type="checkbox" name="solo">
  ${tablaAct(act("28/12/2026", "FIRMA DESPACHO", "TRASLADO", ["despacho", "a+b/c="]) + act("27/12/2026", "CEDULA ELECTRONICA", "CEDULA N° 1", ["cedula", "zz"]), [2])}${VS("c1")}</form></html>`;
const parcial = (html, vs) =>
  `<?xml version="1.0"?><partial-response><changes><update id="x"><![CDATA[${html}]]></update><update id="javax.faces.ViewState"><![CDATA[${vs}]]></update></changes></partial-response>`;

// PDF mínimo con el texto "Hola PJN".
function pdf() {
  const flujo = "BT /F1 12 Tf 20 100 Td (Hola PJN) Tj ET";
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${flujo.length}>>stream\n${flujo}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let s = "%PDF-1.4\n";
  const pos = objs.map((o, i) => {
    const p = s.length;
    s += `${i + 1} 0 obj${o}endobj\n`;
    return p;
  });
  const x = s.length;
  s += `xref\n0 6\n0000000000 65535 f \n${pos.map((p) => String(p).padStart(10, "0") + " 00000 n \n").join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(s);
}

function pjnSimulado() {
  const pedidos = [];
  let sesion = false;
  const html = (b, headers = {}) => new Response(b, { status: 200, headers });
  const redir = (location, cookie) => {
    const h = new Headers({ location });
    if (cookie) h.append("set-cookie", cookie);
    return new Response(null, { status: 302, headers: h });
  };
  const f = async (url, o) => {
    const u = new URL(url);
    const body = o.body ? new URLSearchParams(String(o.body)) : null;
    pedidos.push({ metodo: o.method, url: u, body, cookie: o.headers.Cookie || "" });
    if (u.hostname === "sso.pjn.gov.ar") {
      if (o.method === "GET") return html('<form id="kc-form-login" action="https://sso.pjn.gov.ar/login?a=1&amp;b=2"><input type="hidden" name="credentialId" value=""></form>');
      if (body.get("password") !== "clave") return html('<span class="kc-feedback-text">Clave incorrecta</span><form action="x"></form>');
      return redir("http://scw.pjn.gov.ar/scw/entrar?code=1");
    }
    if (u.pathname === "/scw/entrar") {
      sesion = true;
      return redir("/scw/home.seam", "JSESSIONID=s1; Path=/scw");
    }
    if (!sesion || !(o.headers.Cookie || "").includes("JSESSIONID=s1")) return redir("https://sso.pjn.gov.ar/auth");
    if (u.pathname === "/scw/home.seam") return html("portada");
    if (u.pathname === "/scw/consultaListaRelacionados.seam") {
      if (o.method === "GET") return html(paginaLista([["CIV 000001/2020", "1/02/2020"]], [2]));
      if (body.get("javax.faces.partial.ajax")) return html(parcial(tablaLista([["CIV 000005/2021", "20/12/2026"]], [1]), "v3"));
      assert.equal(body.get("a:order_by_form:camara"), "FECHA");
      assert.equal(body.get("a:order_by_form:j_9"), "a:order_by_form:j_9");
      return html(paginaLista([["COM 081031/1994", ""], ["COM 001234/2025", "28/12/2026"], ["CAF 000077/2016", "28/12/2026"]], [2]));
    }
    if (u.pathname === "/scw/consultaNovedad.seam") return redir("http://scw.pjn.gov.ar/scw/expediente.seam?cid=7");
    if (u.pathname === "/scw/expediente.seam") {
      if (o.method === "GET") return html(paginaCausa);
      return html(parcial(tablaAct(act("1/12/2026", "MOVIMIENTO", "EN LETRA"), [1]), "c2"));
    }
    if (u.pathname === "/scw/viewer.seam") return new Response(pdf(), { headers: { "content-type": "application/pdf" } });
    return new Response("no", { status: 404 });
  };
  return { f, pedidos, vencer: () => (sesion = false) };
}

const cliente = (sim, password = "clave") => new ConsultasClient({ usuario: "20-11111111-2", password, fetch: sim.f, pausaMs: 0 });

async function mcp(sim, { eventos = { items: [], hasNext: false } } = {}) {
  const pjn = {
    usuario: "20111111112",
    buscarExpediente: async ({ camara, numero, anio }) => [
      { id: camara === "CAF" ? 77 : 99, numeracion: `${camara} ${numero}/${anio}`, numeroSubexpediente: 0 },
      { id: 100, numeracion: `${camara} ${numero}/${anio}/1`, numeroSubexpediente: 1 },
    ],
  };
  const portal = { request: async () => { if (eventos instanceof Error) throw eventos; return eventos; } };
  const server = buildServer(pjn, { portal, consultas: cliente(sim) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), c.connect(b)]);
  return async (name, args) => {
    const r = await c.callTool({ name, arguments: args });
    const t = r.content[0].text;
    return { error: !!r.isError, texto: t, json: t?.startsWith("{") ? JSON.parse(t) : null };
  };
}

test("fechas y números de expediente", () => {
  assert.equal(fechaIso("7/08/2026"), "2026-08-07");
  assert.equal(fechaIso(""), null);
  assert.deepEqual(partesExpediente("CCC 017979/2025/TO01/3"), { camara: "CCC", numero: 17979, anio: 2025, sub: "TO01/3" });
  assert.equal(claveCausa("CCC 017979/2025/TO01/3"), claveCausa("CCC 17979/2025/TO1/3"));
});

test("ingresa por el SSO, ordena por fecha y pagina hasta la fecha pedida", async () => {
  const sim = pjnSimulado();
  const r = await cliente(sim).causasConMovimiento("2026-12-27");
  assert.deepEqual(r.causas.map((c) => c.expediente), ["COM 001234/2025", "CAF 000077/2016"]);
  assert.equal(r.completo, true);
  assert.ok(sim.pedidos.every((p) => p.url.protocol === "https:"));
  // La clave solo viaja al SSO y la cookie de Consultas no sale de Consultas.
  assert.ok(sim.pedidos.filter((p) => p.body?.has("password")).every((p) => p.url.hostname === "sso.pjn.gov.ar"));
  assert.ok(sim.pedidos.filter((p) => p.url.hostname === "sso.pjn.gov.ar").every((p) => !p.cookie.includes("JSESSIONID")));
});

test("clave incorrecta: un solo intento y mensaje claro", async () => {
  const sim = pjnSimulado();
  await assert.rejects(cliente(sim, "mala").probar(), /Clave incorrecta/);
  assert.equal(sim.pedidos.filter((p) => p.metodo === "POST").length, 1);
});

test("lee una causa, pagina con el ViewState y reingresa si venció la sesión", async () => {
  const sim = pjnSimulado();
  const c = cliente(sim);
  const r = await c.leerCausa({ idCamara: 10, idExpediente: 99, maxPaginas: 3 });
  assert.equal(r.caratula, "PEREZ C/ GOMEZ");
  assert.equal(r.actuaciones.length, 3);
  assert.equal(r.hay_mas_actuaciones, false);
  assert.deepEqual(r.actuaciones[0], { fecha: "2026-12-28", tipo: "FIRMA DESPACHO", detalle: "TRASLADO", oficina: "050", fojas: "10 / 11", documento_id: "despacho:a+b/c=" });
  const post = sim.pedidos.find((p) => p.metodo === "POST" && p.url.pathname === "/scw/expediente.seam");
  assert.equal(post.url.searchParams.get("cid"), "7");
  assert.equal(post.body.get("javax.faces.ViewState"), "c1");
  assert.ok(post.body.has("todos") && !post.body.has("solo"));
  sim.vencer();
  assert.equal((await c.leerCausa({ idCamara: 10, idExpediente: 99 })).actuaciones.length, 2);
});

test("herramientas: expediente, documento y cédula con confirmación", async () => {
  const sim = pjnSimulado();
  const usar = await mcp(sim);
  const e = await usar("leer_expediente", { camara: "COM", numero: 1234, anio: 2025, desde: "2026-12-28" });
  assert.equal(e.json.actuaciones.length, 1);
  assert.equal(e.json.otros_con_el_mismo_numero[0].idExpediente, 100);
  assert.match((await usar("leer_documento", { documento_id: "despacho:a+b/c=" })).texto, /Hola PJN/);
  assert.equal(sim.pedidos.at(-1).url.searchParams.get("id"), "a+b/c=");
  const antes = sim.pedidos.length;
  const ced = await usar("leer_documento", { documento_id: "cedula:zz" });
  assert.ok(ced.error && /ok/.test(ced.texto));
  assert.equal(sim.pedidos.length, antes, "no pide la cédula al PJN sin confirmación");
});

test("novedades: junta las dos fuentes y avisa si una falla", async () => {
  const items = [{ fechaAccion: Date.parse("2026-12-28T14:00:00Z"), link: { url: "/scw/consultaNovedad.seam?idCamara=2&eid=77" }, payload: { claveExpediente: "CAF 77/2016/CA1", caratulaExpediente: "X", tipoEvento: "despacho" } }];
  const r = await (await mcp(pjnSimulado(), { eventos: { items, hasNext: false } }))("novedades", { desde: "2026-12-27" });
  assert.equal(r.json.total, 2);
  const caf = r.json.causas.find((c) => c.idExpediente === 77);
  assert.equal(caf.entradas.length, 1);
  assert.equal(caf.actuaciones.length, 2);
  const f = await (await mcp(pjnSimulado(), { eventos: new Error("caído") }))("novedades", { desde: "2026-12-27" });
  assert.equal(f.json.total, 2);
  assert.match(f.json.avisos[0], /caído/);
});
