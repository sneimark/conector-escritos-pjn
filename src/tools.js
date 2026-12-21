// Herramientas MCP del conector de Escritos del PJN.
//
// Regla de seguridad: presentar un escrito es irreversible. Por eso el
// conector separa la carga en dos pasos:
//   1. crear_borrador: sube los PDF y guarda el escrito como BORRADOR (no se
//      presenta; se puede revisar en el portal y borrar).
//   2. presentar_borrador: lo envía al juzgado. Solo se ejecuta con la frase
//      de confirmación exacta que devuelve crear_borrador, y la herramienta
//      le indica al modelo que no la use sin el permiso explícito del usuario.

import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  BANDEJAS,
  ESTADOS,
  ESTADO_LEGIBLE,
  MAX_DESCRIPCION,
  MAX_PDF_BYTES,
  PjnError,
} from "./pjn.js";
import { crearSubida, estadoSubida, obtenerArchivo, borrarSubida } from "./uploads.js";

const fecha = (s) =>
  s
    ? new Date(s).toLocaleString("es-AR", {
        timeZone: "America/Argentina/Buenos_Aires",
        dateStyle: "short",
        timeStyle: "short",
      })
    : null;

function resumenEscrito(e) {
  return {
    id: e.id,
    expediente: e.expediente?.numeracion,
    caratula: e.expediente?.caratula?.replace(/\s+/g, " ").trim(),
    dependencia: e.oficina?.descripcion ?? e.expediente?.oficina,
    descripcion: e.descripcion,
    tipo: e.tipoEscritoElectronico || e.tipo,
    estado: e.estado,
    estado_legible: ESTADO_LEGIBLE[e.estado] ?? e.estado,
    presentado: fecha(e.fechaEnvioJuzgado),
    aceptado_por_juzgado: fecha(e.fechaAcepJuzgado),
    ingresado: fecha(e.fechaIngreso),
    fojas: e.fojas,
    autor: e.nombreAutor,
    archivo: e.nombreArchivo,
  };
}

const ok = (data) => ({
  content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

const fail = (err) => ({
  isError: true,
  content: [{ type: "text", text: err instanceof PjnError ? err.message : `Error: ${err?.message || err}` }],
});

const wrap = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    return fail(err);
  }
};

async function leerPdf({ archivo_id, pdf_base64, pdf_url }) {
  let buf;
  if (archivo_id) {
    const a = obtenerArchivo(archivo_id);
    if (!a) {
      throw new PjnError(
        `No hay ningún PDF subido con archivo_id ${archivo_id}. Puede que el usuario todavía no lo haya subido, que el enlace haya vencido o que el servidor se haya reiniciado. Usá preparar_subida para generar otro enlace.`,
      );
    }
    buf = a.buffer;
  } else if (pdf_base64) {
    buf = Buffer.from(pdf_base64.replace(/^data:application\/pdf;base64,/, ""), "base64");
  } else if (pdf_url) {
    const u = new URL(pdf_url);
    if (u.protocol !== "https:") throw new PjnError("pdf_url tiene que ser https.");
    const res = await fetch(u, { redirect: "follow" });
    if (!res.ok) throw new PjnError(`No se pudo descargar el PDF (${res.status}).`);
    buf = Buffer.from(await res.arrayBuffer());
  } else {
    throw new PjnError("Cada adjunto necesita archivo_id (de preparar_subida), pdf_url o pdf_base64.");
  }
  if (buf.subarray(0, 5).toString() !== "%PDF-") throw new PjnError("El archivo no es un PDF válido.");
  if (buf.length > MAX_PDF_BYTES) {
    throw new PjnError(`El PDF pesa ${(buf.length / 1048576).toFixed(1)} MB; el máximo del PJN es 20 MB. Dividilo en partes.`);
  }
  return buf;
}

// Frase de confirmación para presentar: depende del id del borrador y de un
// secreto del servidor, así solo la conoce quien vio el resumen de crear_borrador.
const SECRETO = process.env.CONFIRM_SECRET || process.env.MCP_SECRET || crypto.randomBytes(32).toString("hex");

function codigoConfirmacion(id) {
  const h = crypto.createHmac("sha256", SECRETO).update(`borrador:${id}`).digest("hex").slice(0, 6).toUpperCase();
  return `PRESENTAR ${id} ${h}`;
}

export function buildServer(pjn, { baseUrl = null } = {}) {
  const server = new McpServer(
    { name: "escritos-pjn", version: "0.1.0" },
    {
      instructions:
        "Conector del Sistema de Escritos Web del Poder Judicial de la Nación (Argentina). " +
        "Permite ver la bandeja de escritos (pendientes de despacho o ya gestionados) y presentar escritos en PDF. " +
        "REGLA OBLIGATORIA: nunca presentes un escrito sin el permiso previo y explícito del usuario en el chat, " +
        "dado después de mostrarle expediente, dependencia, tipo, descripción y archivos. " +
        "Para presentar: buscar_expediente → opciones_presentacion → preparar_subida (el usuario sube el PDF por el enlace) → " +
        "crear_borrador con archivo_id → pedir permiso → presentar_borrador. No copies PDFs en base64 a mano.",
    },
  );

  server.registerTool(
    "consultar_escritos",
    {
      title: "Consultar bandeja de escritos",
      description:
        "Lista los escritos del usuario en el Sistema de Escritos del PJN, con su estado. " +
        "Por defecto muestra la bandeja 'Enviados a dependencia' de los últimos 60 días. " +
        "Estados: ENVIADO_A_DEPENDENCIA = presentado y pendiente de despacho; ENVIADO_GESTIONADO = ya despachado por el juzgado; " +
        "PENDIENTE = borrador. Para ver solo pendientes de despacho usá estado=ENVIADO_A_DEPENDENCIA.",
      inputSchema: {
        bandeja: z.enum(BANDEJAS).optional().describe("Bandeja. Default ENVIADOS_A_DEPENDENCIA. MIS_BORRADORES para borradores."),
        estado: z.enum(ESTADOS).optional(),
        desde: z.string().optional().describe("Fecha de ingreso desde, AAAA-MM-DD. Default: hace 60 días."),
        hasta: z.string().optional().describe("Fecha de ingreso hasta, AAAA-MM-DD. Default: hoy."),
        camara: z.string().optional().describe("Código de cámara del expediente, ej. CIV, COM, CAF, CCF, CNT, CSS."),
        numero: z.number().int().optional().describe("Número de expediente."),
        anio: z.number().int().optional().describe("Año del expediente."),
        caratula: z.string().optional(),
        descripcion: z.string().optional(),
        page: z.number().int().min(0).optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(async (a) => {
      const hoy = new Date();
      const iso = (d) => d.toISOString().slice(0, 10);
      const desde = a.desde || iso(new Date(hoy.getTime() - 60 * 86400000));
      const hasta = a.hasta || iso(hoy);
      const r = await pjn.listarEscritos({ ...a, desde, hasta });
      const items = (r?.items || []).map(resumenEscrito);
      const porEstado = {};
      for (const i of items) porEstado[i.estado_legible] = (porEstado[i.estado_legible] || 0) + 1;
      return ok({
        bandeja: a.bandeja || "ENVIADOS_A_DEPENDENCIA",
        periodo: { desde, hasta },
        total: r?.numberOfItems ?? items.length,
        pagina: r?.page ?? 0,
        hay_mas: !!r?.hasNext,
        resumen_por_estado: porEstado,
        escritos: items,
      });
    }),
  );

  server.registerTool(
    "ver_escrito",
    {
      title: "Ver un escrito",
      description: "Devuelve el detalle de un escrito por su id (el id que muestra consultar_escritos).",
      inputSchema: { id: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ id }) => {
      const r = await pjn.listarEscritos({ id, bandeja: "ENVIADOS_A_DEPENDENCIA", page: 0, pageSize: 1 }).catch(() => null);
      const det = await pjn.verEscrito(id);
      const item = r?.items?.find((x) => x.id === id);
      return ok(item ? { ...resumenEscrito(item), detalle: det } : det);
    }),
  );

  server.registerTool(
    "descargar_escrito_pdf",
    {
      title: "Descargar PDF de un escrito",
      description: "Descarga el PDF de un escrito presentado o borrador, por id.",
      inputSchema: { id: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ id }) => {
      const buf = await pjn.descargarPdf(id);
      return {
        content: [
          {
            type: "resource",
            resource: {
              uri: `pjn-escritos://escrito/${id}.pdf`,
              mimeType: "application/pdf",
              blob: buf.toString("base64"),
            },
          },
        ],
      };
    }),
  );

  server.registerTool(
    "buscar_expediente",
    {
      title: "Buscar expediente",
      description:
        "Busca un expediente por cámara, número y año y devuelve su id interno, necesario para presentar escritos. " +
        "Devuelve también los incidentes o subexpedientes con el mismo número.",
      inputSchema: {
        camara: z.string().describe("Código de cámara, ej. CIV, COM, CAF, CCF, CNT, CSS, CFP."),
        numero: z.number().int(),
        anio: z.number().int(),
      },
      annotations: { readOnlyHint: true },
    },
    wrap(async (a) => {
      const r = await pjn.buscarExpediente(a);
      const list = (Array.isArray(r) ? r : [r]).filter(Boolean);
      if (!list.length) return ok("No se encontró el expediente.");
      return ok(
        list.map((e) => ({
          idExpediente: e.id,
          numeracion: e.numeracion,
          subexpediente: e.numeroSubexpediente,
          caratula: e.caratula?.replace(/\s+/g, " ").trim(),
          oficina: e.oficina,
          sin_iniciar: e.sinIniciar,
          materia_penal: e.materiaPenal,
        })),
      );
    }),
  );

  server.registerTool(
    "opciones_presentacion",
    {
      title: "Opciones para presentar en un expediente",
      description:
        "Para un idExpediente, devuelve los destinatarios posibles (juzgado o sala), los tipos de escrito " +
        "(código: E=Escrito, M=Mero trámite, etc.), los tipos de escrito electrónico y los escritos que ya están en bandeja.",
      inputSchema: { idExpediente: z.number().int() },
      annotations: { readOnlyHint: true },
    },
    wrap(async ({ idExpediente }) => {
      const dest = (await pjn.destinatarios(idExpediente)) || [];
      const tipos = {};
      for (const d of dest) {
        const t = await pjn.tiposEscrito(idExpediente, d.id);
        tipos[d.id] = (t?.tipos || []).map((x) => ({ codigo: x.codigoEscrito, descripcion: x.descripcion }));
      }
      const electr = await pjn.tiposEscritoElectronico(idExpediente).catch(() => []);
      const enBandeja = await pjn.escritosEnBandejaDelExpediente(idExpediente).catch(() => null);
      return ok({
        destinatarios: dest.map((d) => ({
          idOficinaDestino: d.id,
          descripcion: d.descripcion,
          caracter: d.caracter,
          usa_voces: d.usaVoces,
          tipos_escrito: tipos[d.id],
        })),
        tipos_escrito_electronico: (electr || []).map((t) => ({ id: t.id, descripcion: t.descripcion })),
        escritos_en_bandeja: (enBandeja?.items || []).map(resumenEscrito),
      });
    }),
  );

  if (baseUrl) {
    server.registerTool(
      "preparar_subida",
      {
        title: "Preparar subida de un PDF",
        description:
          "Genera un enlace de un solo uso (vence en 2 horas) para que el usuario suba un PDF desde su computadora, " +
          "sin pasarlo por el chat. Devuelve el enlace y un archivo_id. Mostrale el enlace al usuario; cuando diga que lo subió, " +
          "verificá con estado_subida y usá el archivo_id en crear_borrador. También acepta un POST binario " +
          "(Content-Type: application/pdf, cabecera X-Filename opcional) al mismo enlace. Llamala una vez por cada PDF.",
        inputSchema: {
          nota: z.string().max(200).optional().describe("Texto que verá el usuario en la página, ej. 'Escrito para CIV 12345/2024'."),
        },
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      wrap(async ({ nota }) => {
        const id = crearSubida(nota || "");
        return ok({
          archivo_id: id,
          enlace_subida: `${baseUrl}/subir/${id}`,
          vence_en: "2 horas",
          instrucciones_para_el_usuario: "Abrí el enlace, elegí el PDF y tocá Subir. Después avisame en el chat.",
          subida_binaria: `curl --data-binary @archivo.pdf -H 'Content-Type: application/pdf' ${baseUrl}/subir/${id}`,
        });
      }),
    );

    server.registerTool(
      "estado_subida",
      {
        title: "Ver si un PDF ya se subió",
        description: "Indica si el usuario ya subió el PDF del archivo_id que devolvió preparar_subida.",
        inputSchema: { archivo_id: z.string() },
        annotations: { readOnlyHint: true },
      },
      wrap(async ({ archivo_id }) => {
        const st = estadoSubida(archivo_id);
        if (st) delete st.nota;
        return ok(st ?? { subido: false, aviso: "El enlace venció o no existe. Generá otro con preparar_subida." });
      }),
    );
  }

  server.registerTool(
    "crear_borrador",
    {
      title: "Crear borrador de escrito (no lo presenta)",
      description:
        "Sube uno o más PDF y guarda el escrito como BORRADOR en 'Mis borradores' del Sistema de Escritos. " +
        "NO lo presenta en el juzgado. Devuelve el id del borrador, un resumen y una frase de confirmación. " +
        "Después mostrale el resumen al usuario y pedile permiso explícito antes de llamar a presentar_borrador. " +
        "Cada PDF: máx. 20 MB. Forma recomendada: archivo_id de preparar_subida. También acepta pdf_url https o, para archivos chicos, pdf_base64.",
      inputSchema: {
        idExpediente: z.number().int(),
        idOficinaDestino: z.number().int().describe("De opciones_presentacion.destinatarios."),
        tipo: z.string().describe("Código del tipo de escrito, ej. 'E' (Escrito) o 'M' (Mero trámite)."),
        idTipoEscritoElectronico: z.number().int().optional(),
        adjuntos: z
          .array(
            z.object({
              descripcion: z.string().min(1).max(MAX_DESCRIPCION).describe("Descripción clara del contenido."),
              nombre_archivo: z.string().optional(),
              archivo_id: z.string().optional().describe("Id devuelto por preparar_subida, una vez que el usuario subió el PDF."),
              pdf_base64: z.string().optional(),
              pdf_url: z.string().url().optional(),
            }),
          )
          .min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    wrap(async (a) => {
      const info = await pjn.usuarioInfo();
      if (info && info.puedeIngresar === false) throw new PjnError("El usuario no está habilitado para ingresar escritos.");
      const dest = (await pjn.destinatarios(a.idExpediente)) || [];
      const d = dest.find((x) => x.id === a.idOficinaDestino);
      if (!d) throw new PjnError("idOficinaDestino no corresponde a este expediente. Usá opciones_presentacion.");
      if (d.usaVoces) {
        throw new PjnError("Esta dependencia exige 'voces' para los adjuntos; este conector todavía no las soporta. Cargalo desde el portal.");
      }
      const tipos = (await pjn.tiposEscrito(a.idExpediente, d.id))?.tipos || [];
      const tipo = tipos.find((t) => t.codigoEscrito === a.tipo);
      if (!tipo) throw new PjnError(`Tipo "${a.tipo}" no válido. Opciones: ${tipos.map((t) => `${t.codigoEscrito}=${t.descripcion}`).join(", ")}`);

      const adjuntosDTO = [];
      const archivos = [];
      for (const [orden, adj] of a.adjuntos.entries()) {
        const buf = await leerPdf(adj);
        const nombre = adj.nombre_archivo || (adj.archivo_id && obtenerArchivo(adj.archivo_id)?.nombre) || `adjunto-${orden + 1}.pdf`;
        const clave = await pjn.subirAdjunto(buf, nombre);
        adjuntosDTO.push({ key: clave, orden, descripcion: adj.descripcion, voces: [] });
        archivos.push({ orden: orden + 1, descripcion: adj.descripcion, archivo: nombre, kb: Math.round(buf.length / 1024) });
      }

      const cuil = pjn.usuario;
      await pjn.guardarBorrador({
        adjuntosDTO,
        cuilAutor: cuil,
        idExpediente: a.idExpediente,
        idOficinaDestino: a.idOficinaDestino,
        tipo: a.tipo,
        idTipoEscritoElectronico: a.idTipoEscritoElectronico,
      });
      for (const adj of a.adjuntos) if (adj.archivo_id) borrarSubida(adj.archivo_id);

      // Buscar el borrador recién creado.
      const hoy = new Date().toISOString().slice(0, 10);
      const r = await pjn.listarEscritos({ bandeja: "MIS_BORRADORES", desde: hoy, hasta: hoy, pageSize: 100 });
      const candidatos = (r?.items || [])
        .filter((e) => e.expediente?.id === a.idExpediente && e.descripcion?.startsWith(a.adjuntos[0].descripcion.slice(0, 40)))
        .sort((x, y) => new Date(y.fechaIngreso) - new Date(x.fechaIngreso));
      const borrador = candidatos[0];
      if (!borrador) {
        return ok({
          aviso: "El borrador se guardó, pero no lo pude identificar. Buscalo con consultar_escritos bandeja=MIS_BORRADORES.",
          archivos,
        });
      }
      const exp = borrador.expediente;
      return ok({
        borrador_id: borrador.id,
        estado: "BORRADOR (todavía NO presentado)",
        expediente: `${exp?.numeracion} - ${exp?.caratula?.replace(/\s+/g, " ").trim()}`,
        destino: d.descripcion,
        tipo: tipo.descripcion,
        archivos,
        frase_confirmacion: codigoConfirmacion(borrador.id),
        siguiente_paso:
          "Mostrale este resumen al usuario y preguntale si autoriza presentarlo. Solo si responde que sí, " +
          "llamá a presentar_borrador con borrador_id y frase_confirmacion. Si no, podés borrarlo con borrar_borrador.",
      });
    }),
  );

  server.registerTool(
    "presentar_borrador",
    {
      title: "PRESENTAR escrito en el juzgado (irreversible)",
      description:
        "Envía al juzgado un borrador creado con crear_borrador. ES IRREVERSIBLE: el escrito queda presentado. " +
        "PROHIBIDO llamarla sin que el usuario haya dado su permiso explícito en el chat para ESTE escrito, " +
        "después de ver expediente, destino, tipo y archivos. Requiere la frase_confirmacion que devolvió crear_borrador.",
      inputSchema: {
        borrador_id: z.number().int(),
        frase_confirmacion: z.string(),
        permiso_del_usuario: z
          .string()
          .min(2)
          .describe("Las palabras textuales con las que el usuario autorizó la presentación."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    wrap(async ({ borrador_id, frase_confirmacion }) => {
      if (codigoConfirmacion(borrador_id) !== frase_confirmacion.trim().toUpperCase()) {
        throw new PjnError(
          "Frase de confirmación inválida. Usá la que devolvió crear_borrador para este borrador, y solo con el permiso del usuario.",
        );
      }
      const hoy = new Date();
      const desde = new Date(hoy.getTime() - 30 * 86400000).toISOString().slice(0, 10);
      const r = await pjn.listarEscritos({ bandeja: "MIS_BORRADORES", id: borrador_id, desde, hasta: hoy.toISOString().slice(0, 10) });
      const b = r?.items?.find((x) => x.id === borrador_id);
      if (!b) throw new PjnError("Ese id no está en 'Mis borradores'. Puede que ya se haya presentado o borrado.");

      await pjn.enviarBorradores([borrador_id]);

      const desp = await pjn
        .listarEscritos({ bandeja: "ENVIADOS_A_DEPENDENCIA", id: borrador_id, desde, hasta: hoy.toISOString().slice(0, 10) })
        .catch(() => null);
      const e = desp?.items?.find((x) => x.id === borrador_id);
      return ok({
        resultado: "Escrito presentado",
        ...(e ? resumenEscrito(e) : { id: borrador_id, expediente: b.expediente?.numeracion }),
      });
    }),
  );

  server.registerTool(
    "borrar_borrador",
    {
      title: "Borrar borrador",
      description: "Elimina un borrador de 'Mis borradores' (solo borradores no presentados).",
      inputSchema: { borrador_id: z.number().int() },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    wrap(async ({ borrador_id }) => {
      const hoy = new Date();
      const desde = new Date(hoy.getTime() - 365 * 86400000).toISOString().slice(0, 10);
      const r = await pjn.listarEscritos({ bandeja: "MIS_BORRADORES", id: borrador_id, desde, hasta: hoy.toISOString().slice(0, 10) });
      if (!r?.items?.some((x) => x.id === borrador_id)) throw new PjnError("Ese id no está en 'Mis borradores'.");
      await pjn.borrarBorradores([borrador_id]);
      return ok(`Borrador ${borrador_id} eliminado.`);
    }),
  );

  server.registerTool(
    "estado_conexion",
    {
      title: "Estado de la conexión con el PJN",
      description: "Verifica que el conector puede iniciar sesión en el PJN y muestra los permisos del usuario.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    wrap(async () => {
      const info = await pjn.usuarioInfo();
      return ok({ conectado: true, usuario: pjn.usuario, ...info, mensaje: info?.mensaje?.texto });
    }),
  );

  return server;
}
