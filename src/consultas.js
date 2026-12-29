// Cliente del Sistema de Consulta Web del PJN
// (https://scw.pjn.gov.ar/scw), de donde salen las causas, sus actuaciones y
// los documentos.
//
// A diferencia de Escritos, no hay una API: son páginas JSF/RichFaces con
// estado de sesión. Por eso se navega como el navegador (cookies, ViewState) y
// se lee el HTML. Los ids "j_idt123" cambian entre versiones del sitio, así que
// nada depende de ellos: los controles se ubican por su función en la página.
//
// Los controles que se usan son: ordenar la lista por fecha, cambiar de página
// y el filtro "Dejar nota" (que solo lista las causas habilitadas). El único
// que deja constancia en un expediente está en `dejarNota`, que se llama
// solamente desde la página donde el abogado marca las causas (src/notas.js).
// No hay código para favoritos ni "Presentar escrito".

import * as cheerio from "cheerio";
import { PjnError, UA, errorIngreso, formularioIngreso } from "./pjn.js";

const BASE = "https://scw.pjn.gov.ar";
const LISTA = "/scw/consultaListaRelacionados.seam";
const FAVORITOS = "/scw/consultaListaFavoritos.seam";
const CAUSA = "/scw/expediente.seam";
const CAUSA_POR_ID = "/scw/consultaNovedad.seam";
const VISOR = "/scw/viewer.seam";
const SSO_HOST = "sso.pjn.gov.ar";

const PAUSA_MS = 250; // entre pedidos, para no cargar el sitio del PJN
const ESPERA_MS = 30_000;
const MAX_SALTOS = 15;

/** Ids de cámara que usa Consultas (los del selector de "Nueva Consulta Pública"). */
export const CAMARAS = Object.fromEntries(
  ("CSJ CIV CAF CCF CNE CSS CPE CNT CFP CCC COM CPF CPN FBB FCR FCB FCT FGR FLP FMP FMZ FPO FPA FRE FSA FRO FSM FTU")
    .split(" ")
    .map((codigo, id) => [codigo, id]),
);

const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** "7/08/2026" → "2026-08-07" (null si no hay fecha). */
export function fechaIso(s) {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || "");
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : null;
}

/** "CCC 017979/2025/TO01/3" → { camara, numero, anio, sub }. La Corte agrega "-00" al final. */
export function partesExpediente(s) {
  const m = /^([A-Z]{3})\s+0*(\d+)\/(\d{4})(?:\/(.+))?$/.exec(limpio(s).replace(/-0+$/, ""));
  return m ? { camara: m[1], numero: Number(m[2]), anio: Number(m[3]), sub: m[4] || null } : null;
}

export class ConsultasClient {
  constructor({ usuario, password, fetch: f = globalThis.fetch, pausaMs = PAUSA_MS }) {
    this.usuario = String(usuario).replace(/\D/g, "");
    this.password = password;
    this.fetch = f;
    this.pausaMs = pausaMs;
    this.cookies = new Map(); // host → Map(nombre → valor)
    this.cola = Promise.resolve();
    this.sesionUsada = false; // ya se leyó algo con la sesión actual
    this.ultimaFalla = null; // por qué no se pudo abrir la última causa
  }

  // ---------- Transporte ----------

  // El sitio guarda en la sesión en qué página está cada consulta: dos
  // operaciones a la vez se pisarían, así que van de a una. Si la sesión venció
  // a mitad de camino, se repite una vez desde cero.
  #enOrden(fn, { repetir = true } = {}) {
    const turno = this.cola.then(() => (repetir ? this.#conSesion(fn) : fn()));
    this.cola = turno.catch(() => {});
    return turno;
  }

  /** Ejecuta una lectura; si la sesión no sirve, la repite una vez con una nueva. */
  async #conSesion(fn) {
    let r;
    try {
      r = await fn();
    } catch (err) {
      if (!err?.sesionPerdida) throw err;
      this.cookies.clear();
      this.sesionUsada = false;
      r = await fn();
    }
    this.sesionUsada = true;
    return r;
  }

  #guardarCookies(host, res) {
    const jar = this.cookies.get(host) || new Map();
    for (const c of res.headers.getSetCookie?.() || []) {
      const [par] = c.split(";");
      const i = par.indexOf("=");
      if (i > 0) jar.set(par.slice(0, i).trim(), par.slice(i + 1).trim());
    }
    this.cookies.set(host, jar);
  }

  /** Pide una URL siguiendo redirecciones a mano y pasando por el ingreso si hace falta. */
  async #pedir(url, { method = "GET", body, headers = {} } = {}) {
    let actual = new URL(url, BASE);
    let ingresos = 0;
    for (let i = 0; i < MAX_SALTOS; i++) {
      if (actual.protocol === "http:") actual.protocol = "https:";
      // Las cookies y la clave nunca salen de los sitios del PJN.
      if (actual.protocol !== "https:" || !actual.hostname.endsWith(".pjn.gov.ar")) {
        throw new PjnError(`El PJN redirigió a un sitio inesperado (${actual.hostname}).`);
      }
      if (this.pausaMs) await new Promise((r) => setTimeout(r, this.pausaMs));
      const cookie = [...(this.cookies.get(actual.hostname) || [])].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await this.fetch(actual, {
        method,
        body,
        headers: { "User-Agent": UA, ...headers, ...(cookie ? { Cookie: cookie } : {}) },
        redirect: "manual",
        signal: AbortSignal.timeout(ESPERA_MS),
      });
      this.#guardarCookies(actual.hostname, res);

      const destino = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && destino) {
        await res.body?.cancel();
        actual = new URL(destino, actual);
        if (![307, 308].includes(res.status)) {
          method = "GET";
          body = undefined;
          headers = {};
        }
        continue;
      }

      if (actual.hostname === SSO_HOST) {
        const html = await res.text();
        if (ingresos++) throw errorIngreso(html);
        const form = formularioIngreso(html, res.status, this);
        actual = new URL(form.action, actual);
        if (actual.hostname !== SSO_HOST) throw new PjnError("El formulario de ingreso del PJN apunta a otro sitio.");
        method = "POST";
        body = form.body;
        headers = { "Content-Type": "application/x-www-form-urlencoded" };
        continue;
      }
      if (!res.ok) throw new PjnError(`Consultas del PJN respondió ${res.status}.`, res.status);
      return { res, url: actual, ingreso: ingresos > 0 };
    }
    throw new PjnError("El PJN redirigió demasiadas veces al abrir Consultas.");
  }

  async #pagina(url, opciones) {
    let r = await this.#pedir(url, opciones);
    // Después de ingresar, el sitio puede dejar en la portada y no en lo pedido.
    if (r.ingreso) r = await this.#pedir(url, opciones);
    return { $: cheerio.load(await r.res.text()), url: r.url };
  }

  // ---------- Formularios JSF ----------

  #campos($, form) {
    const campos = new URLSearchParams();
    form.find("input, select, textarea").each((_, el) => {
      const e = $(el);
      const nombre = e.attr("name");
      const tipo = (e.attr("type") || "").toLowerCase();
      if (!nombre || e.attr("disabled") !== undefined) return;
      if (["submit", "button", "image", "file", "reset"].includes(tipo)) return;
      if (["checkbox", "radio"].includes(tipo) && e.attr("checked") === undefined) return;
      campos.append(nombre, el.tagName === "select" ? e.find("option[selected]").attr("value") ?? "" : e.attr("value") ?? (tipo === "checkbox" ? "on" : ""));
    });
    return campos;
  }

  #destino(form, url) {
    const destino = new URL(form.attr("action") || url, url);
    const cid = url.searchParams.get("cid");
    if (cid && !destino.searchParams.has("cid")) destino.searchParams.set("cid", cid);
    if (destino.origin !== BASE || ![LISTA, FAVORITOS, CAUSA].includes(destino.pathname)) {
      throw new PjnError("La página de Consultas cambió: el formulario apunta a otro lugar.");
    }
    return destino;
  }

  /**
   * Pasa a la página n de una tabla. `estado` es { $, url, form, $pag, vs }:
   * la página original y el último fragmento recibido.
   */
  async #irAPagina(estado, n, contenedor) {
    const enlace = estado.$pag(`${contenedor} a`)
      .filter((_, a) => limpio(estado.$pag(a).text()) === String(n))
      .first();
    const id = enlace.attr("id");
    if (!id) return null;
    const pagina = await this.#ajax(estado, id, { conversationPropagation: "join" });
    if (pagina.vacia) throw sesionPerdida("no devolvió la página pedida de la lista");
    return pagina;
  }

  /**
   * Acciona un control RichFaces como lo hace la página y devuelve el fragmento
   * recibido. `vacia` es true si el PJN procesó el pedido sin cambiar nada en
   * pantalla, que es una respuesta válida (p. ej. al elegir una causa con el lápiz).
   */
  async #ajax(estado, id, extra = {}) {
    const campos = this.#campos(estado.$, estado.form);
    campos.set("javax.faces.ViewState", estado.vs);
    for (const [k, v] of Object.entries({
      "javax.faces.source": id,
      "javax.faces.partial.event": "click",
      "javax.faces.partial.execute": `${id} @component`,
      "javax.faces.partial.render": "@component",
      ...extra,
      "org.richfaces.ajax.component": id,
      [id]: id,
      rfExt: "null",
      "AJAX:EVENTS_COUNT": "1",
      "javax.faces.partial.ajax": "true",
    })) campos.set(k, v);

    const { res, ingreso } = await this.#pedir(this.#destino(estado.form, estado.url), {
      method: "POST",
      body: campos,
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "Faces-Request": "partial/ajax" },
    });
    const xml = cheerio.load(await res.text(), { xmlMode: true });
    // Tuvo que ingresar de nuevo, o el PJN manda a otra página: el pedido no se procesó.
    if (ingreso || !xml("partial-response").length) throw sesionPerdida("pidió ingresar de nuevo");
    if (xml("partial-response > redirect, partial-response > error").length) {
      throw sesionPerdida(limpio(xml("error-name").text()) || "redirigió a otra página");
    }
    let html = "";
    let vs = estado.vs;
    xml("update").each((_, u) => {
      const t = xml(u).text();
      if ((xml(u).attr("id") || "").includes("ViewState")) vs = t;
      else html += t;
    });
    return { ...estado, $pag: cheerio.load(html), vs, vacia: !html.trim() };
  }

  #estado($, url, form) {
    const vs = form.find('[name="javax.faces.ViewState"]').attr("value");
    if (!vs) throw new PjnError("La página de Consultas cambió: falta el estado del formulario.");
    return { $, url, form, $pag: $, vs };
  }

  /**
   * Abre la lista con el filtro "Dejar nota" puesto: el PJN muestra solo las
   * causas en las que se puede dejar nota en ese momento.
   */
  async #listaParaNota() {
    let { $, url } = await this.#pagina(LISTA);
    const boton = () => $('input[id$="FiltroSearchDejarNota"]');
    const puesto = () => /quitar/i.test(boton().attr("value") || "");
    if (!puesto()) {
      const form = boton().closest("form");
      if (!form.length) throw cambio($, 'el filtro "Dejar nota"');
      const campos = this.#campos($, form);
      campos.set(boton().attr("name"), boton().attr("value"));
      ({ $, url } = await this.#pagina(this.#destino(form, url), {
        method: "POST",
        body: campos,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }));
      if (!puesto()) throw cambio($, 'el filtro "Dejar nota"');
    }
    const form = $('form[id$="tablaConsultaForm"]');
    // Sin causas habilitadas puede no haber tabla.
    return form.length ? this.#estado($, url, form) : null;
  }

  // ---------- Lectura ----------

  /** Causas en las que el PJN permite dejar nota ahora. No deja ninguna. */
  causasParaNota({ maxPaginas = 40 } = {}) {
    return this.#enOrden(async () => {
      let estado = await this.#listaParaNota();
      const causas = [];
      for (let n = 1; estado; ) {
        causas.push(...leerLista(estado.$pag).filter((c) => c.control_nota).map(({ control_nota, ...c }) => c));
        if (++n > maxPaginas) return { causas, completo: false };
        estado = await this.#irAPagina(estado, n, ".pagination");
      }
      return { causas, completo: true };
    });
  }

  /**
   * Todas las causas en trámite de una de las dos listas de Consultas, que no
   * coinciden: "Relacionados" (la arma el PJN) y "Favoritos" (la carga el
   * abogado). `total` es la cantidad que informa el PJN (null si no la muestra);
   * `completo` es false si se leyeron menos.
   */
  listaCompleta({ favoritos = false, maxPaginas = 60 } = {}) {
    return this.#enOrden(async () => {
      const { $, url } = await this.#pagina(favoritos ? FAVORITOS : LISTA);
      const texto = limpio($("body").text());
      const form = $('form[id$="tablaConsultaForm"]');
      if (!form.length || !leerLista($).length) {
        if (favoritos && /favoritos/i.test(texto)) return { causas: [], completo: true };
        throw cambio($, "la lista de causas");
      }
      const total = Number(/total de (\d+)/i.exec(texto)?.[1]) || null;
      const causas = [];
      let estado = this.#estado($, url, form);
      let n = 1;
      for (; estado && n <= maxPaginas; estado = await this.#irAPagina(estado, ++n, ".pagination")) {
        causas.push(...leerLista(estado.$pag).map(({ control_nota, ...c }) => c));
      }
      return { causas, total, completo: total ? causas.length >= total : !estado };
    });
  }

  /** Causas en trámite de "Relacionados" con última actuación desde `desde` (AAAA-MM-DD), la más nueva primero. */
  causasConMovimiento(desde, { maxPaginas = 20 } = {}) {
    return this.#enOrden(async () => {
      let { $, url } = await this.#pagina(LISTA);
      const orden = $('form[id$="order_by_form"]');
      const combo = orden.find("select").filter((_, s) => $(s).find('option[value="FECHA"]').length > 0);
      const boton = orden.find("a").filter((_, a) => limpio($(a).text()) === "Ordenar");
      const accion = /\{'([^']+)':'\1'/.exec((boton.attr("onclick") || "").replaceAll("\\", ""))?.[1];
      if (!combo.length || !accion) throw cambio($, "la lista de causas");
      const campos = this.#campos($, orden);
      campos.set(combo.attr("name"), "FECHA");
      campos.set(accion, accion);
      ({ $, url } = await this.#pagina(this.#destino(orden, url), {
        method: "POST",
        body: campos,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }));

      const form = $('form[id$="tablaConsultaForm"]');
      if (!form.length) throw cambio($, "la lista de causas");
      let estado = this.#estado($, url, form);
      const causas = [];
      let completo = false;
      for (let n = 1; ; ) {
        const filas = leerLista(estado.$pag);
        if (!filas.length && n === 1) throw cambio($, "la lista de causas");
        causas.push(...filas.filter((c) => c.ultima_actuacion && c.ultima_actuacion >= desde).map(({ control_nota, ...c }) => c));
        // Las causas sin fecha vienen primero; las demás, de la más nueva a la más vieja.
        if (filas.some((c) => c.ultima_actuacion && c.ultima_actuacion < desde)) {
          completo = true;
          break;
        }
        if (++n > maxPaginas) break;
        const sig = await this.#irAPagina(estado, n, ".pagination");
        if (!sig) {
          completo = filas.length < 15;
          break;
        }
        estado = sig;
      }
      return { causas, completo };
    });
  }

  /** Datos y actuaciones de una causa, de la más nueva a la más vieja. */
  async leerCausa(opciones) {
    try {
      const causa = await this.#enOrden(() => this.#leerCausa(opciones));
      this.ultimaFalla = null;
      return causa;
    } catch (err) {
      this.ultimaFalla = err?.message || String(err);
      throw err;
    }
  }

  async #leerCausa({ idCamara, idExpediente, desde, maxPaginas = 1 }) {
    const u = new URL(CAUSA_POR_ID, BASE);
    u.search = new URLSearchParams({ identificacion: this.usuario, idCamara, eid: idExpediente }).toString();
    const { $, url } = await this.#pagina(u);
    const form = $("form").filter((_, f) => $(f).attr("id") === "expediente");
    if (url.pathname !== CAUSA || !form.length) {
      // Una sesión con uso puede dejar de abrir causas aunque la lista siga andando:
      // se prueba una vez con una nueva antes de decir que la causa no se puede ver.
      const err = new PjnError(
        `Consultas no mostró esa causa, tampoco con una sesión nueva. Puede ser una falla del PJN, o que la causa sea reservada o no esté vinculada a tu usuario. ` +
          `Respondió ${url.pathname}: "${avisoPjn($) || limpio($("title").text()) || "sin título"}".`,
      );
      err.sesionPerdida = this.sesionUsada;
      throw err;
    }
    const dato = (fin) => limpio($(`[id$=":${fin}"]`).first().text()) || null;
    const numeracion = /\b[A-Z]{3}\s+\d{4,6}\/\d{4}(?:\/[\w\-]+)*/.exec(limpio(form.text()))?.[0] || null;

    let estado = this.#estado($, url, form);
    const actuaciones = [];
    let hayMas = false;
    for (let n = 1; ; ) {
      const filas = leerActuaciones(estado.$pag);
      if (!filas) throw cambio($, "las actuaciones");
      actuaciones.push(...filas);
      const llegoAlLimite = desde && filas.some((a) => a.fecha && a.fecha < desde);
      const haySiguiente = estado.$pag('[id$="divPagesAct"] a').filter((_, a) => limpio(estado.$pag(a).text()) === String(n + 1)).length > 0;
      if (llegoAlLimite) break;
      if (++n > maxPaginas || !haySiguiente) {
        hayMas = haySiguiente;
        break;
      }
      const sig = await this.#irAPagina(estado, n, '[id$="divPagesAct"]');
      estado = sig;
    }
    return {
      expediente: numeracion,
      caratula: dato("detailCover"),
      dependencia: dato("detailDependencia"),
      situacion: dato("detailSituation"),
      actuaciones: desde ? actuaciones.filter((a) => !a.fecha || a.fecha >= desde) : actuaciones,
      hay_mas_actuaciones: hayMas,
      notas_propias: leerNotas($, this.usuario),
    };
  }

  /** Baja el PDF de una actuación. */
  descargarDocumento({ tipo, id }) {
    return this.#enOrden(async () => {
      const u = new URL(VISOR, BASE);
      u.search = new URLSearchParams({ id, tipoDoc: tipo }).toString();
      let r = await this.#pedir(u);
      if (r.ingreso) r = await this.#pedir(u);
      const buf = Buffer.from(await r.res.arrayBuffer());
      if (buf.subarray(0, 5).toString() !== "%PDF-") {
        const formato = (r.res.headers.get("content-type") || "").split(";")[0];
        throw new PjnError(
          formato && !/html/.test(formato)
            ? `El documento no es un PDF (${formato}). Abrilo desde el portal.`
            : "El PJN no devolvió ese documento. Volvé a leer la causa para obtener un documento_id nuevo.",
        );
      }
      return buf;
    });
  }

  // ---------- Dejar nota ----------

  /**
   * Deja nota en UNA causa y comprueba en el expediente que haya quedado.
   * Tiene efecto en la causa: solo la llama src/notas.js, con causas que el
   * abogado marcó. Los pasos previos, que no dejan constancia, se repiten una
   * vez si la sesión no sirve. La confirmación nunca: ante la duda, informa y no
   * insiste. Si lanza un error, la confirmación no se envió y no quedó nota.
   *
   * @returns {{ resultado: "dejada" | "ya_tenia" | "no_habilitada" | "rechazada" | "sin_confirmar", hora?: string, motivo?: string }}
   */
  dejarNota({ expediente, caratula, idCamara, idExpediente, hoy }) {
    const notaDeHoy = async () => (await this.#leerCausa({ idCamara, idExpediente })).notas_propias.find((n) => n.fecha === hoy);
    const comprobar = () => this.#conSesion(notaDeHoy).catch(() => null);
    // Llega hasta la ventana de confirmación, sin confirmar.
    const elegir = async () => {
      const previa = await notaDeHoy();
      if (previa) return { resultado: "ya_tenia", hora: previa.hora };

      let estado = await this.#listaParaNota();
      let fila;
      for (let n = 1; estado; ) {
        const iguales = leerLista(estado.$pag).filter((c) => c.expediente === expediente && c.caratula === caratula);
        if (iguales.length > 1) throw new PjnError("Hay dos filas iguales en la lista; dejá esta nota desde el portal.");
        fila = iguales[0];
        if (fila) break;
        estado = await this.#irAPagina(estado, ++n, ".pagination");
      }
      if (!fila?.control_nota) return { resultado: "no_habilitada" };

      // El lápiz elige la causa y abre la ventana de confirmación.
      // La ventana ya viene en la página: el PJN puede responder sin contenido.
      const elegida = await this.#ajax(estado, fila.control_nota);
      const negativa = avisoPjn(elegida.$pag);
      if (negativa) return { resultado: "rechazada", motivo: negativa };
      const enFragmento = elegida.$pag('form[id$="dejarNotaForm"]');
      const $popup = enFragmento.length ? elegida.$pag : estado.$;
      const popup = $popup('form[id$="dejarNotaForm"]');
      const confirmar = popup.find('[id$=":botonAceptar"]').attr("id");
      if (!confirmar || !/confirma dejar nota/i.test(limpio(popup.text()))) throw cambio($popup, 'la confirmación de "Dejar nota"');
      return { ventana: { ...elegida, $: $popup, form: popup }, confirmar };
    };
    return this.#enOrden(
      async () => {
        const { ventana, confirmar, ...final } = await this.#conSesion(elegir);
        if (!ventana) return final;

        let error;
        let aviso;
        try {
          const r = await this.#ajax(ventana, confirmar);
          aviso = avisoPjn(r.$pag);
        } catch (err) {
          error = err; // pudo haberse registrado igual: lo dice el expediente
        }
        let nota = await comprobar();
        if (!nota) {
          await new Promise((r) => setTimeout(r, this.pausaMs * 10));
          nota = await comprobar();
        }
        if (nota) return { resultado: "dejada", hora: nota.hora };
        if (aviso) return { resultado: "rechazada", motivo: aviso };
        return { resultado: "sin_confirmar", ...(error ? { motivo: error.message } : {}) };
      },
      { repetir: false },
    );
  }

  /** Prueba el ingreso a Consultas. */
  probar() {
    return this.#enOrden(async () => {
      const { $ } = await this.#pagina(LISTA);
      if (!leerLista($).length) throw cambio($, "la lista de causas");
      return true;
    });
  }
}

function sesionPerdida(detalle) {
  const e = new PjnError(`Se perdió la sesión con Consultas del PJN (${detalle}). Probá de nuevo.`);
  e.sesionPerdida = true;
  return e;
}

function cambio($, que) {
  return new PjnError(
    `No pude leer ${que} en Consultas del PJN (página "${limpio($("title").text()) || "sin título"}"). ` +
      "Puede que el PJN haya cambiado el sitio y haya que actualizar el conector.",
  );
}

/** Filas de la "Lista de Expedientes Relacionados". */
export function leerLista($) {
  const filas = [];
  $('table[id$=":dataTable"] tr').each((_, tr) => {
    const c = $(tr).children("td").map((_, td) => limpio($(td).text())).get();
    // El encabezado no trae número. Hay causas viejas que el PJN muestra sin año ("COM 001234").
    if (c.length < 5 || !/^[A-Z]{3}\s+\d/.test(c[0])) return;
    const fila = { expediente: c[0], dependencia: c[1], caratula: c[2], situacion: c[3], ultima_actuacion: fechaIso(c[4]) };
    // Solo con el filtro "Dejar nota" puesto hay una última columna con el lápiz.
    const ultima = $(tr).children("td").last();
    if (/^Dejar nota/i.test(limpio(ultima.text()))) fila.control_nota = ultima.find("a[id]").attr("id");
    filas.push(fila);
  });
  return filas;
}

/** Mensaje de error o advertencia que muestra el PJN en una respuesta; null si no hay. */
function avisoPjn($) {
  const texto = limpio($(".rf-msgs-err, .rf-msgs-wrn, .rf-msg-err, .rf-msg-wrn, .alert-danger, .alert-warning").first().text());
  return texto ? `El PJN respondió: ${texto.slice(0, 300)}` : null;
}

/** Notas que dejó el propio usuario (las últimas, de la primera página del libro de notas). */
export function leerNotas($, cuit) {
  const notas = [];
  $('[id="expediente:notas-table"] tr').each((_, tr) => {
    const c = $(tr).children("td").map((_, td) => limpio($(td).text())).get();
    if (c.length >= 3 && c[2].includes(cuit)) notas.push({ fecha: fechaIso(c[0]), hora: /\d{1,2}:\d{2}/.exec(c[2])?.[0] });
  });
  return notas;
}

/** Filas de la solapa "Actuaciones"; null si la tabla no está. */
export function leerActuaciones($) {
  const tabla = $('[id="expediente:action-table"]');
  if (!tabla.length) return null;
  const filas = [];
  tabla.find("tr").each((_, tr) => {
    const tds = $(tr).children("td");
    if (tds.length < 6) return;
    const celda = (i) => {
      const td = tds.eq(i).clone();
      td.find(".sr-only, script, style").remove();
      return limpio(td.text());
    };
    const fila = {
      fecha: fechaIso(celda(2)),
      tipo: celda(3),
      detalle: celda(4),
      oficina: celda(1).replace(/^Oficina:\s*/, ""),
      fojas: celda(5) || undefined,
    };
    const href = tds.eq(0).find('a[href*="viewer.seam"]').first().attr("href");
    if (href) {
      const q = new URL(href, BASE).searchParams;
      if (q.get("id") && q.get("tipoDoc")) fila.documento_id = `${q.get("tipoDoc")}:${q.get("id")}`;
    }
    filas.push(fila);
  });
  return filas;
}
