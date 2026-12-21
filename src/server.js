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
import { PjnClient } from "./pjn.js";
import { buildServer } from "./tools.js";

const pjn = new PjnClient({ usuario: process.env.PJN_USUARIO, password: process.env.PJN_PASSWORD });

if (process.argv.includes("--stdio")) {
  const server = buildServer(pjn);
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
  app.use(express.json({ limit: "60mb" }));

  app.get("/", (_req, res) => res.type("text").send("conector-escritos-pjn OK"));

  app.post("/mcp/:secret", async (req, res) => {
    if (!secretOk(req.params.secret)) return res.status(404).end();
    const server = buildServer(pjn);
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
