#!/usr/bin/env node
// Servidor MCP del conector de Escritos del PJN.
//
// Modo HTTP (para agregarlo en Claude como conector personalizado):
//   PJN_USUARIO=20xxxxxxxx9 PJN_PASSWORD=... MCP_SECRET=<clave larga> node src/server.js
//   URL del conector: https://<tu-servidor>/mcp/<MCP_SECRET>
//
// Modo stdio (Claude Desktop / Claude Code local):
//   node src/server.js --stdio

import crypto from "node:crypto";
import express from "express";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { motivoSinNota } from "./dias.js";
import { PjnClient, PORTAL } from "./pjn.js";
import { ConsultasClient } from "./consultas.js";
import { buildServer } from "./tools.js";
import { iniciarNotas, listaNotas, paginaNotas, resultadoNotas, verificacionNotas } from "./notas.js";
import { guardarArchivo, paginaSubida, estadoSubida } from "./uploads.js";

motivoSinNota(); // avisa al arrancar si DIAS_INHABILES está mal escrita

const cuenta = { usuario: process.env.PJN_USUARIO, password: process.env.PJN_PASSWORD };
const pjn = new PjnClient(cuenta); // Escritos
const portal = new PjnClient({ ...cuenta, ...PORTAL }); // "Entradas" del portal
const consultas = new ConsultasClient(cuenta); // expedientes

if (process.argv.includes("--stdio")) {
  const server = buildServer(pjn, { baseUrl: null, portal, consultas });
  await server.connect(new StdioServerTransport());
} else {
  const secret = process.env.MCP_SECRET;
  if (!secret || secret.length < 24) {
    console.error("Definí MCP_SECRET con al menos 24 caracteres (es la parte secreta de la URL del conector).");
    process.exit(1);
  }
  const secretBuf = Buffer.from(secret);
  const secretOk = (s) => {
    const b = Buffer.from(String(s || ""));
    return b.length === secretBuf.length && crypto.timingSafeEqual(b, secretBuf);
  };

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  const baseUrlDe = (req) =>
    (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

  // Subida de PDFs con enlace de un solo uso (lo genera la herramienta preparar_subida).
  app.get("/subir/:id", (req, res) => {
    const st = estadoSubida(req.params.id);
    if (!st) return res.status(404).type("text").send("El enlace venció o no existe. Pedile a Claude uno nuevo.");
    res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").type("html").send(paginaSubida(req.params.id, st.subido ? "Este enlace ya se usó." : st.nota));
  });
  app.post("/subir/:id", express.raw({ type: () => true, limit: "21mb" }), (req, res) => {
    let nombre = req.get("x-filename") || "escrito.pdf";
    try {
      nombre = decodeURIComponent(nombre);
    } catch {}
    const r = guardarArchivo(req.params.id, Buffer.isBuffer(req.body) ? req.body : null, nombre);
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json(r);
  });
  // Página donde el abogado marca en qué causas dejar nota (la genera preparar_notas).
  app.get("/notas/:id", (req, res) => {
    const l = listaNotas(req.params.id);
    if (!l) return res.status(404).type("text").send("El enlace venció o no existe. Pedile a Claude uno nuevo.");
    const nonce = crypto.randomBytes(16).toString("base64");
    res
      .set("Cache-Control", "no-store")
      .set("Referrer-Policy", "no-referrer")
      .set("X-Frame-Options", "DENY")
      .set("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`)
      .type("html")
      .send(paginaNotas(l, nonce, verificacionNotas(req.params.id)));
  });
  app.post("/notas/:id", express.json({ limit: "50kb" }), (req, res) => {
    const r = iniciarNotas(req.params.id, req.body?.marcadas, { pjn, consultas });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.status(202).json(r);
  });
  app.get("/notas/:id/estado", (req, res) => {
    const r = resultadoNotas(req.params.id);
    if (!r) return res.status(404).json({ error: "El enlace venció o no existe." });
    res.set("Cache-Control", "no-store").json(r);
  });
  app.use((err, req, res, next) => {
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "El archivo supera el máximo permitido." });
    next(err);
  });

  app.use(express.json({ limit: "60mb" }));

  app.get("/", (_req, res) => res.type("text").send("conector-escritos-pjn OK"));

  app.post("/mcp/:secret", async (req, res) => {
    if (!secretOk(req.params.secret)) return res.status(404).end();
    const server = buildServer(pjn, { baseUrl: baseUrlDe(req), portal, consultas });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("Error MCP:", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Error interno" }, id: null });
      }
    }
  });

  const notAllowed = (req, res) => {
    if (!secretOk(req.params.secret)) return res.status(404).end();
    res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Método no permitido" }, id: null });
  };
  app.get("/mcp/:secret", notAllowed);
  app.delete("/mcp/:secret", notAllowed);

  const port = Number(process.env.PORT || 8787);
  app.listen(port, () => console.log(`conector-escritos-pjn escuchando en :${port}`));
}
