// Pruebas de la lectura con un PJN simulado. Todos los datos son inventados.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ConsultasClient, fechaIso, partesExpediente } from "../src/consultas.js";
import { claveCausa } from "../src/lectura.js";
import { diaBsAs, motivoSinNota, pascua } from "../src/dias.js";
import { crearListaNotas, iniciarNotas, listaNotas, paginaNotas, resultadoNotas, verificarResto } from "../src/notas.js";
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

function pjnSimulado({ sinFavoritos = false, masFavoritos = false, abreHasta = Infinity } = {}) {
  const pedidos = [];
  let sesion = false;
  let ingresos = 0;
  let abiertas = 0; // causas en esta sesión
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
      ingresos++;
      abiertas = 0;
      return redir("/scw/home.seam", "JSESSIONID=s1; Path=/scw");
    }
    if (!sesion || !(o.headers.Cookie || "").includes("JSESSIONID=s1")) return redir("https://sso.pjn.gov.ar/auth");
    if (u.pathname === "/scw/home.seam") return html("portada");
    if (u.pathname === "/scw/consultaListaRelacionados.seam") {
      if (o.method === "GET") return html(paginaLista([["CIV 000001/2020", "1/02/2020"], ["COM 000333", "3/04/2001"]], [2]) + "total de 3");
      if (body.get("javax.faces.partial.ajax")) return html(parcial(tablaLista([["CIV 000005/2021", "20/12/2026"]], [1]), "v3"));
      assert.equal(body.get("a:order_by_form:camara"), "FECHA");
      assert.equal(body.get("a:order_by_form:j_9"), "a:order_by_form:j_9");
      return html(paginaLista([["COM 081031/1994", ""], ["COM 001234/2025", "28/12/2026"], ["CAF 000077/2016", "28/12/2026"]], [2]));
    }
    if (u.pathname === "/scw/consultaListaFavoritos.seam") {
      const propia = (h) => h.replaceAll("consultaListaRelacionados", "consultaListaFavoritos");
      if (sinFavoritos) return html("<body>Lista de Expedientes Favoritos</body>");
      return html(propia(paginaLista([["COM 001234/2025", "28/12/2026"], ["CSJ 004321/2014-00", "28/12/2026"], ["CIV 000001/2020", "1/02/2020"]], []) + (masFavoritos ? "total de 99" : "")));
    }
    // La sesión deja de abrir causas, pero sigue mostrando la lista.
    if (u.pathname === "/scw/consultaNovedad.seam" && ++abiertas > abreHasta) return redir("/scw/home.seam");
    if (u.pathname === "/scw/consultaNovedad.seam") return redir("http://scw.pjn.gov.ar/scw/expediente.seam?cid=7");
    if (u.pathname === "/scw/expediente.seam") {
      if (o.method === "GET") return html(paginaCausa);
      return html(parcial(tablaAct(act("1/12/2026", "MOVIMIENTO", "EN LETRA"), [1]), "c2"));
    }
    if (u.pathname === "/scw/viewer.seam") return new Response(pdf(), { headers: { "content-type": "application/pdf" } });
    return new Response("no", { status: 404 });
  };
  return { f, pedidos, vencer: () => (sesion = false), ingresos: () => ingresos };
}

const cliente = (sim, password = "clave") => new ConsultasClient({ usuario: "20-11111111-2", password, fetch: sim.f, pausaMs: 0 });

async function mcp(sim, { eventos = { items: [], hasNext: false } } = {}) {
  const pjn = {
    usuario: "20111111112",
    buscarExpediente: async ({ camara, numero, anio }) => [
      { id: { CAF: 77, CSJ: 55 }[camara] || 99, numeracion: `${camara} ${numero}/${anio}`, numeroSubexpediente: 0 },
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
  assert.deepEqual(partesExpediente("CSJ 004321/2014-00"), { camara: "CSJ", numero: 4321, anio: 2014, sub: null });
  assert.equal(claveCausa("CSJ 004321/2014/1-00"), "CSJ 4321/2014/1");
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

test("herramientas: expediente, documento y cédula agregada", async () => {
  const sim = pjnSimulado();
  const usar = await mcp(sim);
  const e = await usar("leer_expediente", { camara: "COM", numero: 1234, anio: 2025, desde: "2026-12-28" });
  assert.equal(e.json.actuaciones.length, 1);
  assert.equal(e.json.otros_con_el_mismo_numero[0].idExpediente, 100);
  assert.match((await usar("leer_documento", { documento_id: "despacho:a+b/c=" })).texto, /Hola PJN/);
  assert.equal(sim.pedidos.at(-1).url.searchParams.get("id"), "a+b/c=");
  assert.match((await usar("leer_documento", { documento_id: "cedula:zz" })).texto, /Hola PJN/);
  assert.match((await usar("leer_documento", { documento_id: "deo:zz" })).texto, /Hola PJN/);
  assert.equal(sim.pedidos.at(-1).url.searchParams.get("tipoDoc"), "deo");
});

test("novedades: junta las dos fuentes y avisa si una falla", async () => {
  const items = [{ fechaAccion: Date.parse("2026-12-28T14:00:00Z"), link: { url: "/scw/consultaNovedad.seam?idCamara=2&eid=77" }, payload: { claveExpediente: "CAF 77/2016/CA1", caratulaExpediente: "X", tipoEvento: "despacho" } }];
  const r = await (await mcp(pjnSimulado(), { eventos: { items, hasNext: false } }))("novedades", { desde: "2026-12-27" });
  assert.deepEqual(r.json.causas.map((c) => !!c.fuera_de_favoritos), [false, false, true], "primero las de Favoritos");
  assert.equal(r.json.causas[2].idExpediente, 77);
  assert.equal(r.json.total, 3, "la causa que solo está en Favoritos aparece, y la repetida una vez");
  assert.equal(r.json.avisos, undefined);
  assert.ok(r.json.causas.some((c) => c.expediente === "CSJ 004321/2014-00" && c.actuaciones));
  const corta = await (await mcp(pjnSimulado(), { eventos: { items, hasNext: false } }))("novedades", { desde: "2026-12-27", detallar: false });
  assert.equal(corta.json.total, 3, "el recurso /CA1 no repite la causa");
  const futura = await (await mcp(pjnSimulado(), { eventos: { items: [{ ...items[0], fechaAccion: Date.parse("2026-12-29T14:00:00Z") }], hasNext: false } }))("novedades", { desde: "2026-12-29" });
  assert.match(futura.json.causas[0].aclaracion, /todavía no lo muestra/);
  const sin = await (await mcp(pjnSimulado({ sinFavoritos: true })))("novedades", { desde: "2026-12-27", detallar: false });
  assert.equal(sin.json.total, 2);
  assert.match(sin.json.avisos[0], /Favoritos.*vacía/);
  const caf = r.json.causas.find((c) => c.idExpediente === 77);
  assert.equal(caf.entradas.length, 1);
  assert.equal(caf.actuaciones.length, 2);
  const f = await (await mcp(pjnSimulado(), { eventos: new Error("caído") }))("novedades", { desde: "2026-12-27" });
  assert.equal(f.json.total, 3);
  assert.match(f.json.avisos[0], /caído/);
});

test("nuevos_en_relacionados: avisa solo lo que no está en Favoritos ni se avisó antes", async () => {
  const usar = await mcp(pjnSimulado());
  const primera = (await usar("nuevos_en_relacionados", {})).json;
  assert.deepEqual(primera.punto_de_partida, ["COM 333", "CIV 5/2021"], "recorre todas las páginas y descarta las de Favoritos");
  assert.equal(primera.nuevas, undefined);
  const igual = (await usar("nuevos_en_relacionados", { conocidas: primera.punto_de_partida })).json;
  assert.deepEqual(igual.nuevas, []);
  assert.equal(igual.punto_de_partida, undefined);
  const nueva = (await usar("nuevos_en_relacionados", { conocidas: ["CIV 000009/2019", "COM 000333"] })).json;
  assert.equal(nueva.nuevas[0].expediente, "CIV 000005/2021");
  assert.deepEqual(nueva.punto_de_partida, ["CIV 9/2019", "COM 333", "CIV 5/2021"]);
  assert.match((await (await mcp(pjnSimulado({ masFavoritos: true })))("nuevos_en_relacionados", {})).texto, /Favoritos: leí 3 de 99/);
  assert.match((await (await mcp(pjnSimulado({ sinFavoritos: true })))("nuevos_en_relacionados", {})).texto, /vacía/);
});

// ---------- Dejar nota ----------

const MARTES = Date.parse("2026-12-29T15:00:00Z");
const HOY = new Date(MARTES).toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const HOY_AR = HOY.split("-").reverse().join("/");

/** PJN simulado con el filtro "Dejar nota". `fallar`: la confirmación no deja la nota. */
function pjnConNotas({ fallar = false, rechazar = null, lapiz = "ventana", cerradas = [], previas = [] } = {}) {
  const causas = [["CIV 000010/2020", "UNO"], ["COM 000020/2021", "DOS"], ["CCF 000030/2022", "TRES"], ["COM 000040", "SIN AÑO"]];
  const notas = new Map(previas.map((eid) => [String(eid), 1])); // eid → cantidad
  const confirmadas = [];
  let elegida = null;
  const ids = { 10: 0, 20: 1, 30: 2 };
  const popup = `<form id="t:p:dejarNotaForm" action="/scw/consultaListaRelacionados.seam">¿Confirma dejar nota en el expediente seleccionado?<input type="submit" id="t:p:dejarNotaForm:botonAceptar" name="t:p:dejarNotaForm:botonAceptar" value="Confirmar">${VS("n1")}</form>`;
  const lista = (filtro) => `<form id="f" action="/scw/consultaListaRelacionados.seam"><input type="submit" id="f:consultaFiltroSearchDejarNota" name="f:filtro" value="${filtro ? "Quitar filtro dejar nota" : "Dejar nota"}">${VS("n1")}</form>${popup}
    <form id="t:tablaConsultaForm" action="/scw/consultaListaRelacionados.seam"><table id="t:x:dataTable">${causas
      .map(([e, c], i) => `<tr><td>${e}</td><td>J</td><td>${c}</td><td>EN LETRA</td><td>${HOY_AR}</td><td></td><td></td>${filtro ? `<td><span>Dejar nota:</span><a id="t:x:${i}:lapiz" href="#">x</a></td>` : ""}</tr>`)
      .join("")}</table>${VS("n1")}</form>`;
  const f = async (url, o) => {
    const u = new URL(url);
    const b = o.body ? new URLSearchParams(String(o.body)) : null;
    if (u.pathname.endsWith("consultaNovedad.seam") && cerradas.includes(Number(u.searchParams.get("eid")))) return new Response(null, { status: 302, headers: { location: "/scw/consultaListaRelacionados.seam" } });
    if (u.pathname.endsWith("consultaNovedad.seam")) return new Response(null, { status: 302, headers: { location: `/scw/expediente.seam?cid=${u.searchParams.get("eid")}` } });
    if (u.pathname.endsWith("expediente.seam")) {
      const n = notas.get(u.searchParams.get("cid"));
      return new Response(paginaCausa.replace("</form>", `<table id="expediente:notas-table"><tr><th>FECHA</th></tr>
        <tr><td>${HOY_AR}</td><td>OTRA PERSONA</td><td>08:00 Hs, - 27999999999</td></tr>${n ? `<tr><td>${HOY_AR}</td><td>YO</td><td>10:30 Hs, - 20111111112</td></tr>` : ""}</table></form>`));
    }
    if (o.method === "GET") return new Response(lista(false));
    const src = b.get("javax.faces.source");
    if (!src) return new Response(lista(b.has("f:filtro")));
    if (src.endsWith(":lapiz")) {
      elegida = Number(src.split(":")[2]);
      if (rechazar === "elegir") return new Response(parcial('<div class="alert alert-danger">Día inhábil</div>', "n2"));
      if (lapiz === "vacio") return new Response(parcial("", "n2"));
      if (lapiz === "perdida") return new Response('<?xml version="1.0"?><partial-response><redirect url="/scw/home.seam"/></partial-response>');
      return new Response(parcial(popup, "n2"));
    }
    assert.equal(src, "t:p:dejarNotaForm:botonAceptar");
    assert.equal(b.get("javax.faces.ViewState"), "n2");
    if (rechazar === "confirmar") return new Response(parcial('<span class="rf-msgs-err">Día inhábil</span>', "n3"));
    confirmadas.push(causas[elegida][1]);
    if (!fallar) notas.set(Object.keys(ids).find((k) => ids[k] === elegida), 1);
    return new Response(parcial("<p>listo</p>", "n3"));
  };
  const pjn = { usuario: "20111111112", buscarExpediente: async ({ camara, numero, anio }) => [{ id: numero, numeracion: `${camara} ${numero}/${anio}` }] };
  return { f, confirmadas, pjn };
}

async function listaDe(sim) {
  const consultas = cliente(sim);
  const { causas } = await consultas.causasParaNota();
  const id = crearListaNotas(causas.map((c, i) => ({ ...c, idCamara: i + 1 })));
  return { id, consultas, causas };
}

test("nota: listar no deja ninguna y se deja solo en las marcadas", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  const sim = pjnConNotas();
  const { id, consultas, causas } = await listaDe(sim);
  assert.equal(causas.length, 4);
  assert.deepEqual(sim.confirmadas, []);
  assert.equal(iniciarNotas(id, [], { pjn: sim.pjn, consultas }).status, 400);
  assert.equal(iniciarNotas(id, [7], { pjn: sim.pjn, consultas }).status, 400);
  assert.ok(iniciarNotas(id, [2, 0], { pjn: sim.pjn, consultas }).ok);
  assert.equal(iniciarNotas(id, [1], { pjn: sim.pjn, consultas }).status, 409, "un solo uso");
  await listaNotas(id).trabajo;
  assert.deepEqual(sim.confirmadas, ["TRES", "UNO"]);
  assert.deepEqual(resultadoNotas(id).marcadas.map((c) => [c.resultado, c.hora]), [["dejada", "10:30"], ["dejada", "10:30"]]);
  // Otra lista el mismo día: no repite la nota.
  const otra = await listaDe(sim);
  iniciarNotas(otra.id, [0], { pjn: sim.pjn, consultas: otra.consultas });
  await listaNotas(otra.id).trabajo;
  assert.equal(resultadoNotas(otra.id).marcadas[0].resultado, "ya_tenia");
  assert.equal(sim.confirmadas.length, 2);
});

test("nota: una respuesta vacía al elegir la causa es válida; una sesión perdida no deja nada", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  const sim = pjnConNotas({ lapiz: "vacio" });
  const { id, consultas } = await listaDe(sim);
  iniciarNotas(id, [1], { pjn: sim.pjn, consultas });
  await listaNotas(id).trabajo;
  assert.equal(resultadoNotas(id).marcadas[0].resultado, "dejada");
  assert.deepEqual(sim.confirmadas, ["DOS"]);

  const rota = pjnConNotas({ lapiz: "perdida" });
  const l = await listaDe(rota);
  iniciarNotas(l.id, [0, 1], { pjn: rota.pjn, consultas: l.consultas });
  await listaNotas(l.id).trabajo;
  assert.deepEqual(resultadoNotas(l.id).marcadas.map((c) => c.resultado), ["no_dejada", "no_dejada"]);
  assert.match(resultadoNotas(l.id).marcadas[0].motivo, /Se perdió la sesión/);
  assert.deepEqual(rota.confirmadas, []);
});

test("nota: si una causa no abre, no queda nota ahí y sigue con las demás", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  const sim = pjnConNotas({ cerradas: [10] });
  const { id, consultas } = await listaDe(sim);
  iniciarNotas(id, [0, 1], { pjn: sim.pjn, consultas });
  await listaNotas(id).trabajo;
  assert.deepEqual(resultadoNotas(id).marcadas.map((c) => c.resultado), ["no_dejada", "dejada"]);
  assert.deepEqual(sim.confirmadas, ["DOS"]);
});

test("nota: verifica cuáles ya tienen nota de hoy y dice cuáles no pudo", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  const sim = pjnConNotas({ cerradas: [10], previas: [20] });
  const { id, consultas } = await listaDe(sim);
  assert.deepEqual(resultadoNotas(id).verificacion, ["falta", "falta", "falta", "falta"]);
  await verificarResto(id, { pjn: sim.pjn, consultas });
  assert.deepEqual(resultadoNotas(id).verificacion, ["no_se_pudo", "con_nota", "sin_nota", "no_se_pudo"], "la nota de otra persona no cuenta");
  assert.deepEqual(sim.confirmadas, []);
});

test("si la sesión deja de abrir causas, entra de nuevo una sola vez", async () => {
  const sim = pjnSimulado({ abreHasta: 2 });
  const c = cliente(sim);
  await Promise.all(Array.from({ length: 5 }, () => c.leerCausa({ idCamara: 10, idExpediente: 99 })));
  assert.equal(sim.ingresos(), 3);
  assert.equal(c.ultimaFalla, null);
  const nunca = pjnSimulado({ abreHasta: 0 });
  const d = cliente(nunca);
  await d.probar();
  await assert.rejects(d.leerCausa({ idCamara: 10, idExpediente: 99 }), /tampoco con una sesión nueva/);
  assert.equal(nunca.ingresos(), 2);
  assert.match(d.ultimaFalla, /no mostró esa causa/);
});

test("nota: si no se puede comprobar, no insiste y frena el resto", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  const sim = pjnConNotas({ fallar: true });
  const { id, consultas } = await listaDe(sim);
  iniciarNotas(id, [0, 1], { pjn: sim.pjn, consultas });
  await listaNotas(id).trabajo;
  assert.deepEqual(resultadoNotas(id).marcadas.map((c) => c.resultado), ["sin_confirmar", "no_intentada"]);
  assert.equal(sim.confirmadas.length, 1);
});

test("nota: la página escapa los textos del expediente y no marca nada de antemano", () => {
  const html = paginaNotas({ estado: "pendiente", causas: [{ expediente: "CIV 1/2020", caratula: '<script>x()</script>"', movimientos: [{ tipo: "<img>", detalle: "&" }] }] }, "n");
  assert.ok(!html.includes("<script>x()") && !html.includes("<img>") && !/value="0"[^>]*checked/.test(html));
});

test("nota: Claude no tiene ninguna herramienta que la deje", async () => {
  const server = buildServer({}, { baseUrl: "https://x", portal: {}, consultas: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), c.connect(b)]);
  const nombres = (await c.listTools()).tools.map((t) => t.name).filter((n) => /nota/.test(n));
  assert.deepEqual(nombres.sort(), ["estado_notas", "preparar_notas"]);
});

const sePuede = (d, extra = "") => motivoSinNota(Date.parse(`${d}T15:00:00Z`), extra) === null;

test("nota: solo martes y viernes, con la fecha de Buenos Aires", async (t) => {
  const dias = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"];
  assert.deepEqual(dias.map((d) => sePuede(d)), [false, true, false, false, false, false, false]);
  assert.equal(motivoSinNota(Date.parse("2026-12-30T02:00:00Z"), ""), null, "martes 23 h en Buenos Aires");
  assert.match(motivoSinNota(Date.parse("2026-12-29T02:00:00Z"), ""), /martes y viernes/, "lunes 23 h en Buenos Aires");

  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-28T15:00:00Z") });
  const sim = pjnConNotas();
  const { id, consultas } = await listaDe(sim);
  const r = iniciarNotas(id, [0], { pjn: sim.pjn, consultas });
  assert.equal(r.status, 409);
  assert.match(r.error, /martes y viernes/);
  assert.deepEqual(sim.confirmadas, []);

  const server = buildServer({}, { baseUrl: "https://x", portal: {}, consultas: {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), c.connect(b)]);
  const lista = await c.callTool({ name: "preparar_notas", arguments: {} });
  assert.match(lista.content[0].text, /martes y viernes/);
});

test("nota: ni feriados ni inhábiles judiciales", () => {
  assert.deepEqual([2026, 2027, 2028].map(pascua), ["2026-04-05", "2027-03-28", "2028-04-16"]);
  // Todos martes o viernes: Año Nuevo, feria de enero, Carnaval, Viernes Santo, Malvinas, 25/5, 9/7, 16/11.
  for (const d of ["2027-01-01", "2027-01-05", "2027-01-29", "2027-02-09", "2027-03-26", "2027-04-02", "2027-05-25", "2027-07-09", "2027-11-16"]) assert.ok(!sePuede(d), d);
  for (const d of ["2027-02-02", "2027-02-12", "2027-03-30", "2027-06-18", "2027-08-03", "2027-12-07"]) assert.ok(sePuede(d), d);
  // Feria de invierno y asuetos: se bloquean cuando están cargados.
  const feria = "2027-12-24, 2027-07-19/2027-07-30";
  assert.ok(sePuede("2027-07-13") && sePuede("2027-07-13", feria) && !sePuede("2027-07-20", feria) && !sePuede("2027-07-30", feria));
  assert.ok(!sePuede("2027-12-24", feria) && sePuede("2027-12-24"));
  assert.throws(() => motivoSinNota(Date.parse("2026-12-28T15:00:00Z"), "24/12/2027"), /DIAS_INHABILES/);
  assert.equal(diaBsAs(Date.parse("2026-12-29T02:00:00Z")), "2026-12-28");
});

test("nota: si no se puede, pasa al martes o viernes hábil siguiente", () => {
  const aviso = (d, extra = "") => motivoSinNota(Date.parse(`${d}T15:00:00Z`), extra);
  assert.match(aviso("2026-12-28"), /martes 29\/12\/2026/);
  assert.match(aviso("2027-01-01"), /martes 02\/02\/2027/, "Año Nuevo cae en la feria de enero");
  assert.match(aviso("2027-02-09"), /viernes 12\/02\/2027/, "Carnaval");
  assert.match(aviso("2027-03-26"), /martes 30\/03\/2027/, "Viernes Santo");
  assert.match(aviso("2027-12-24", "2027-12-24"), /martes 28\/12\/2027/);
});

test("nota: si el PJN no la ofrece o la rechaza, no se deja y se informa", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: MARTES });
  for (const rechazar of ["elegir", "confirmar"]) {
    const sim = pjnConNotas({ rechazar });
    const { id, consultas } = await listaDe(sim);
    iniciarNotas(id, [0, 1], { pjn: sim.pjn, consultas });
    await listaNotas(id).trabajo;
    const [primera, segunda] = resultadoNotas(id).marcadas;
    assert.deepEqual([primera.resultado, segunda.resultado], ["rechazada", "no_intentada"]);
    assert.match(primera.motivo, /Día inhábil/);
    assert.deepEqual(sim.confirmadas, []);
  }
  // Estaba en la lista, pero al momento de dejarla el PJN ya no la ofrece.
  const sim = pjnConNotas();
  const id = crearListaNotas([{ expediente: "CIV 000099/2020", caratula: "OTRA", idCamara: 1 }]);
  iniciarNotas(id, [0], { pjn: sim.pjn, consultas: cliente(sim) });
  await listaNotas(id).trabajo;
  assert.equal(resultadoNotas(id).marcadas[0].resultado, "no_habilitada");
  assert.deepEqual(sim.confirmadas, []);
});
