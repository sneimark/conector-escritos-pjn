// Cliente del Sistema de Escritos Web del PJN (https://escritos.pjn.gov.ar).
//
// La app web es una SPA que habla con una API REST en /api, autenticada con un
// token Bearer emitido por el SSO del PJN (Keycloak, realm "pjn", cliente
// público "pjn-escritos"). Este cliente reproduce ese mismo inicio de sesión
// (Authorization Code + PKCE) con el CUIT/CUIL y la contraseña del usuario y
// renueva el token solo cuando vence.

import crypto from "node:crypto";

export const SSO_BASE = "https://sso.pjn.gov.ar/auth/realms/pjn/protocol/openid-connect";
export const API_BASE = "https://escritos.pjn.gov.ar/api";
export const CLIENT_ID = "pjn-escritos";
export const REDIRECT_URI = "https://escritos.pjn.gov.ar/auth/callback";

// La portada del portal ("Entradas") usa el mismo SSO con otro cliente público
// y otra API. De ahí salen los despachos y notificaciones más recientes.
export const PORTAL = {
  clientId: "pjn-portal",
  redirectUri: "https://portalpjn.pjn.gov.ar/auth/callback",
  apiBase: "https://api.pjn.gov.ar",
};

export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export const BANDEJAS = [
  "ENVIADOS_A_DEPENDENCIA",
  "MIS_BORRADORES",
  "ENVIADOS_A_AUTORIZADOR",
  "BORRADORES_DE_AUTORIZADO",
  "ARCHIVADOS",
];

export const ESTADOS = [
  "PENDIENTE",
  "ENVIADO_A_DEPENDENCIA",
  "ENVIADO_GESTIONADO",
  "ENVIADO_ARCHIVADO",
  "ENVIADO_BORRADO",
  "ENVIADO_A_AUTORIZADOR",
  "DESCONOCIDO",
];

export const ESTADO_LEGIBLE = {
  PENDIENTE: "Borrador (no presentado)",
  ENVIADO_A_DEPENDENCIA: "En dependencia: presentado, pendiente de despacho",
  ENVIADO_GESTIONADO: "Gestionado: el juzgado ya lo despachó",
  ENVIADO_ARCHIVADO: "Archivado por el juzgado",
  ENVIADO_BORRADO: "Borrado por el juzgado",
  ENVIADO_A_AUTORIZADOR: "Enviado al autorizador",
  DESCONOCIDO: "Desconocido",
};

export const MAX_PDF_BYTES = 20 * 1024 * 1024; // límite de la app web
export const MAX_DESCRIPCION = 180; // límite de la app web sin "voces"

export class PjnError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Convierte 2026-12-21 (o 21/12/2026) al formato DDMMYYYY que pide la API. */
export function toDDMMYYYY(value) {
  if (!value) return undefined;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (m) return `${m[3]}${m[2]}${m[1]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (m) return `${m[1].padStart(2, "0")}${m[2].padStart(2, "0")}${m[3]}`;
  if (/^\d{8}$/.test(value)) return value;
  throw new PjnError(`Fecha inválida: ${value}. Usá AAAA-MM-DD.`);
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }
  store(res) {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const c of list) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

function decodeHtml(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Arma el envío del formulario de ingreso del SSO (Keycloak). */
export function formularioIngreso(html, status, { usuario, password }) {
  const formMatch = /<form[^>]*id="kc-form-login"[^>]*>([\s\S]*?)<\/form>/i.exec(html) ||
    /<form[^>]*>([\s\S]*?)<\/form>/i.exec(html);
  const actionMatch = /<form[^>]*action="([^"]+)"/i.exec(formMatch ? formMatch[0] : html);
  if (!actionMatch) {
    throw new PjnError(`No se encontró el formulario de ingreso del SSO del PJN (HTTP ${status}).`);
  }
  const body = new URLSearchParams();
  for (const m of (formMatch ? formMatch[1] : "").matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
    const name = /name="([^"]+)"/i.exec(m[0]);
    const value = /value="([^"]*)"/i.exec(m[0]);
    if (name) body.set(name[1], value ? decodeHtml(value[1]) : "");
  }
  body.set("username", usuario);
  body.set("password", password);
  body.set("credentialId", body.get("credentialId") ?? "");
  return { action: decodeHtml(actionMatch[1]), body };
}

/** Error legible cuando el SSO vuelve a mostrar el ingreso en vez de dejar pasar. */
export function errorIngreso(html) {
  const err = /class="[^"]*(?:kc-feedback-text|alert-error|pf-c-alert__title)[^"]*"[^>]*>([^<]+)</i.exec(html);
  return new PjnError(
    "El PJN no aceptó el inicio de sesión" +
      (err ? `: ${decodeHtml(err[1]).trim()}` : ". Revisá CUIT y contraseña, o entrá una vez al portal por si pide cambiar la clave o aceptar algo."),
    401,
  );
}

function b64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class PjnClient {
  constructor({ usuario, password, clientId = CLIENT_ID, redirectUri = REDIRECT_URI, apiBase = API_BASE }) {
    if (!usuario || !password) {
      throw new Error("Faltan PJN_USUARIO y PJN_PASSWORD en las variables de entorno.");
    }
    this.usuario = String(usuario).replace(/\D/g, "");
    this.password = password;
    this.clientId = clientId;
    this.redirectUri = redirectUri;
    this.apiBase = apiBase;
    this.token = null; // { access_token, refresh_token, expires_at, refresh_expires_at }
    this.loginPromise = null;
    this.camaras = null;
  }

  // ---------- Autenticación ----------

  async login() {
    const jar = new CookieJar();
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const authUrl = new URL(`${SSO_BASE}/auth`);
    authUrl.search = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code",
      scope: "openid",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();

    let res = await fetch(authUrl, { headers: { "User-Agent": UA }, redirect: "manual" });
    jar.store(res);
    const html = await res.text();
    const { action, body } = formularioIngreso(html, res.status, this);

    res = await fetch(action, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: jar.header(),
      },
      body,
      redirect: "manual",
    });
    jar.store(res);
    const location = res.headers.get("location");
    if (!location || !location.startsWith(this.redirectUri)) {
      throw errorIngreso(await res.text().catch(() => ""));
    }
    const cb = new URL(location);
    if (cb.searchParams.get("state") !== state) throw new PjnError("Respuesta del SSO inválida (state).");
    const code = cb.searchParams.get("code");
    if (!code) throw new PjnError("El SSO no devolvió un código de autorización.");

    await this.#tokenRequest({
      grant_type: "authorization_code",
      client_id: this.clientId,
      code,
      redirect_uri: this.redirectUri,
      code_verifier: verifier,
    });
  }

  async #tokenRequest(params) {
    const res = await fetch(`${SSO_BASE}/token`, {
      method: "POST",
      headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new PjnError(`El SSO del PJN rechazó el pedido de token (${data.error || res.status}).`, 401);
    }
    const now = Date.now() / 1000;
    this.token = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: now + (data.expires_in || 300),
      refresh_expires_at: now + (data.refresh_expires_in || 1800),
    };
  }

  async accessToken() {
    const now = Date.now() / 1000;
    if (this.token && this.token.expires_at - 30 > now) return this.token.access_token;
    if (this.loginPromise) {
      await this.loginPromise;
      return this.token.access_token;
    }
    this.loginPromise = (async () => {
      if (this.token?.refresh_token && this.token.refresh_expires_at - 30 > now) {
        try {
          await this.#tokenRequest({
            grant_type: "refresh_token",
            client_id: this.clientId,
            refresh_token: this.token.refresh_token,
          });
          return;
        } catch {
          // si falla la renovación, se vuelve a iniciar sesión
        }
      }
      await this.login();
    })();
    try {
      await this.loginPromise;
    } finally {
      this.loginPromise = null;
    }
    return this.token.access_token;
  }

  // ---------- API ----------

  async request(method, path, { query, json, form, raw } = {}, retry = true) {
    // Defensa extra: este conector nunca presenta ni envía escritos.
    if (/\/escritos\/(enviarBorrador|enviarToAutorizador)\b/.test(path)) {
      throw new PjnError("Este conector no puede presentar escritos. Presentalo desde el Sistema de Escritos del PJN.");
    }
    const url = new URL(this.apiBase + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
      }
    }
    const headers = { Authorization: `Bearer ${await this.accessToken()}`, "User-Agent": UA };
    let body;
    if (json !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      body = JSON.stringify(json);
    } else if (form) {
      body = form;
    }
    const res = await fetch(url, { method, headers, body });
    if (res.status === 401 && retry) {
      this.token = null;
      return this.request(method, path, { query, json, form, raw }, false);
    }
    if (!res.ok) {
      let msg = "";
      try {
        const data = await res.json();
        msg = data.message || data.mensaje || JSON.stringify(data);
      } catch {
        msg = await res.text().catch(() => "");
      }
      throw new PjnError(`El PJN respondió ${res.status} en ${method} ${path}${msg ? `: ${msg}` : ""}`, res.status);
    }
    if (raw) return res;
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  usuarioInfo() {
    return this.request("GET", "/usuario/info");
  }

  async listarCamaras() {
    if (!this.camaras) this.camaras = await this.request("GET", "/camaras");
    return this.camaras;
  }

  async camaraId(codigo) {
    const cams = await this.listarCamaras();
    const c = cams.find((x) => x.codigo.toUpperCase() === String(codigo).toUpperCase());
    if (!c) {
      throw new PjnError(`Cámara "${codigo}" desconocida. Opciones: ${cams.map((x) => x.codigo).join(", ")}`);
    }
    return c.id;
  }

  async listarEscritos(f = {}) {
    const query = {
      bandeja: f.bandeja || "ENVIADOS_A_DEPENDENCIA",
      estado: f.estado,
      fechaDesde: toDDMMYYYY(f.desde),
      fechaHasta: toDDMMYYYY(f.hasta),
      camaraExpediente: f.camara ? await this.camaraId(f.camara) : undefined,
      numeroExpediente: f.numero,
      anioExpediente: f.anio,
      caratulaExpediente: f.caratula,
      descripcion: f.descripcion,
      id_escrito: f.id,
      page: f.page ?? 0,
      pageSize: f.pageSize ?? 50,
    };
    return this.request("GET", "/escritos", { query });
  }

  verEscrito(id) {
    return this.request("GET", `/escritos/${id}`);
  }

  async descargarPdf(id) {
    const res = await this.request("GET", `/escritos/${id}/pdf`, { raw: true });
    return Buffer.from(await res.arrayBuffer());
  }

  async buscarExpediente({ camara, numero, anio }) {
    return this.request("GET", "/expedientes", {
      query: { camara: await this.camaraId(camara), numero, anio },
    });
  }

  destinatarios(idExpediente) {
    return this.request("GET", `/destinatarios/${idExpediente}`);
  }

  tiposEscrito(idExpediente, idOficina) {
    return this.request("GET", "/tipos-escrito", { query: { idExpediente, idOficina } });
  }

  tiposEscritoElectronico(idExpediente) {
    return this.request("GET", "/tipos-escrito-electronico", { query: { idExpediente } });
  }

  escritosEnBandejaDelExpediente(idExpediente) {
    return this.request("GET", `/escritos/expediente/${idExpediente}/en-bandeja`);
  }

  async subirAdjunto(buffer, nombreArchivo) {
    const form = new FormData();
    form.append("file", new Blob([buffer], { type: "application/pdf" }), nombreArchivo);
    const r = await this.request("POST", "/adjuntos", { form });
    if (!r?.clave) throw new PjnError("El PJN no devolvió la clave del adjunto.");
    return r.clave;
  }

  /**
   * Guarda un BORRADOR. Nunca presenta: envioATribunal y envioAutorizador van
   * siempre en false y no se pueden cambiar desde afuera.
   */
  guardarBorrador(datos) {
    const { envioATribunal, envioAutorizador, cuilAutorizador, ...resto } = datos;
    return this.request("POST", "/escritos/ingresar", {
      json: { ...resto, envioATribunal: false, envioAutorizador: false },
    });
  }

  borrarBorradores(ids) {
    return this.request("POST", "/escritos/borrar", { json: ids });
  }
}
