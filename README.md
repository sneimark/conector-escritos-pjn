# Conector del PJN para Claude

Conector MCP para el portal del **Poder Judicial de la Nación**: lee tus expedientes
(scw.pjn.gov.ar, "Consultas") y trabaja con el Sistema de Escritos Web (escritos.pjn.gov.ar).

Permite que Claude:

- **Lea tus causas en vivo**: actuaciones, texto de los despachos y escritos, y novedades de todas
  las causas en trámite.
- **Prepare las notas**: te arma la lista de causas habilitadas y vos marcás en cuáles dejar nota.
- **Vea tu bandeja de escritos** y su estado: presentados y *pendientes de despacho*
  ("En dependencia"), ya *gestionados/despachados*, borradores y archivados.
- **Deje cargados como borrador** los escritos en PDF que le pases. **El conector no puede presentar
  escritos**: la presentación la hacés siempre vos desde el Sistema de Escritos.

## Herramientas

| Herramienta | Qué hace | ¿Modifica algo? |
|---|---|---|
| `leer_expediente` | Carátula, situación y actuaciones de una causa, desde una fecha si se quiere. | No |
| `leer_documento` | Texto de un despacho, escrito o cédula agregada a la causa (o el PDF, si es una imagen). | No |
| `novedades` | Causas en trámite con movimiento desde una fecha, y qué se movió en cada una. Primero las de Favoritos. | No |
| `nuevos_en_relacionados` | Causas de Relacionados que no están en Favoritos y no se avisaron antes. El conector no guarda datos: Claude recuerda las ya avisadas. | No |
| `preparar_notas` | Lista las causas habilitadas para dejar nota y da un enlace para que las marques. | No, hasta que confirmás en la página |
| `estado_notas` | En qué causas quedó la nota, comprobado en el expediente. | No |
| `consultar_escritos` | Lista la bandeja con estado, expediente, dependencia y fechas. Filtros por estado, fechas, expediente. | No |
| `ver_escrito` | Detalle de un escrito. | No |
| `descargar_escrito_pdf` | Baja el PDF de un escrito. | No |
| `buscar_expediente` | Busca por cámara/número/año y da el id interno. | No |
| `opciones_presentacion` | Juzgado o sala destinatario del expediente y escritos ya en bandeja. | No |
| `preparar_subida` | Da un enlace de un solo uso (2 h) para que subas el PDF desde tu computadora, sin pasarlo por el chat. | Guarda el PDF temporalmente |
| `estado_subida` | Indica si ya subiste el PDF de ese enlace. | No |
| `crear_borrador` | Sube los PDF y guarda el escrito como **borrador** en "Mis borradores". No lo presenta. | Crea un borrador (se puede borrar) |
| `borrar_borrador` | Borra un borrador no presentado. | Borra un borrador |
| `estado_conexion` | Prueba el ingreso a Escritos, Consultas y el portal, y muestra tus permisos (firma, autorizados). | No |

### Cómo se pasan los PDF

Lo recomendado es `preparar_subida`: Claude te da un enlace, lo abrís, elegís el PDF y tocás "Subir".
El archivo queda en la memoria del servidor (no en disco) hasta que Claude crea el borrador, y ahí se
borra. Si no se usa, se borra solo a las 2 horas. Con el plan gratuito de Render, si el servicio se
duerme entre la subida y el borrador, hay que volver a subirlo. `crear_borrador` también acepta una
URL https pública del PDF, o base64 para archivos muy chicos.

### Cómo se deja nota

Solo los martes y viernes que no sean feriado ni inhábiles judiciales, hora de Buenos Aires. Los demás
días el conector no arma la lista ni deja notas, aunque el PJN muestre causas habilitadas,
y avisa cuál es el próximo martes o viernes hábil.

Ya conoce los feriados de fecha fija, Carnaval, Viernes Santo, la feria de enero y el 16 de noviembre.
Lo que se publica durante el año (feria de invierno, asuetos de la Corte) se agrega en la variable
opcional `DIAS_INHABILES`, por ejemplo `2027-12-24,2027-07-19/2027-07-30`. Mientras no
estén cargados, el freno es el propio PJN: el conector solo deja nota donde el PJN la ofrece en ese momento.

1. `preparar_notas` trae las causas que el PJN habilita en ese momento, con sus últimos movimientos.
   La página dice cuáles ya tienen nota tuya de hoy (se pueden ocultar), cuáles no y cuáles no se pudieron
   verificar. La verificación sigue unos minutos mientras mirás la lista.
2. Abrís el enlace, marcás las causas y confirmás. Ninguna viene marcada. Sirve una vez y solo ese día.
3. El conector deja la nota de a una causa y comprueba en el expediente que haya quedado. Si falla
   antes de confirmar, no queda nota y sigue con la próxima. Si el PJN la rechaza o no se puede comprobar,
   frena. La confirmación nunca se envía dos veces.

Claude no tiene ninguna herramienta para dejar nota por su cuenta.

### El conector no presenta escritos

1. `crear_borrador` guarda el escrito en "Mis borradores" y te muestra expediente, destino, tipo y archivos.
2. Vos entrás a escritos.pjn.gov.ar → "Mis borradores", lo revisás y lo presentás.

No hay ninguna herramienta para presentar, y el código rechaza cualquier pedido a los endpoints de
envío del PJN (`/escritos/enviarBorrador` y `/escritos/enviarToAutorizador`).

## Pruebas

`npm test` corre las pruebas con páginas simuladas (datos inventados), sin conectarse al PJN.

## Instalación

Claude.ai solo acepta conectores personalizados que estén en internet por HTTPS, así que el conector
tiene que correr en un servidor (igual que DONNA). Necesitás:

- `PJN_USUARIO`: tu CUIT/CUIL del portal.
- `PJN_PASSWORD`: tu contraseña del portal. Se carga **solo en el servidor**, nunca en el chat.
- `MCP_SECRET`: una clave larga aleatoria (`openssl rand -hex 24`). Forma parte de la URL y es lo
  que impide que otro use el conector: no la compartas.

### Opción A: Render / Railway / Fly.io (Docker)

1. Subí esta carpeta a un repositorio privado de GitHub.
2. Creá un servicio web desde el repositorio (usa el `Dockerfile`).
3. Cargá las tres variables de entorno.
4. Cuando esté en línea, la URL del conector es `https://<tu-servicio>/mcp/<MCP_SECRET>`.

> Si el PJN bloqueara IPs de fuera de Argentina, elegí un servidor con salida desde Argentina
> (por ejemplo un VPS local) o la opción C.

### Opción B: cualquier servidor con Node 20+

```bash
npm ci --omit=dev
PJN_USUARIO=... PJN_PASSWORD=... MCP_SECRET=... PORT=8787 npm start
```

Ponelo detrás de HTTPS (Caddy, nginx, Cloudflare Tunnel).

### Opción C: en tu Mac, con Claude Desktop (sin servidor)

En `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "escritos-pjn": {
      "command": "node",
      "args": ["/ruta/a/conector-escritos-pjn/src/server.js", "--stdio"],
      "env": { "PJN_USUARIO": "20XXXXXXXX9", "PJN_PASSWORD": "..." }
    }
  }
}
```

En este modo el conector solo funciona en los chats de Claude Desktop de esa Mac.

### Agregarlo en Claude

Configuración → Conectores → **Agregar conector personalizado** → nombre "PJN Escritos" y la URL
`https://<tu-servicio>/mcp/<MCP_SECRET>`. Sin OAuth.

Primera prueba: pedile a Claude "usá estado_conexion del conector de escritos".

## Cómo funciona por dentro

- Inicia sesión en el SSO del PJN (Keycloak, realm `pjn`, cliente `pjn-escritos`) con el mismo flujo
  que la página web (código de autorización + PKCE) y renueva el token solo.
- Usa la API REST de la app: `/api/escritos`, `/api/expedientes`, `/api/destinatarios/{id}`,
  `/api/tipos-escrito`, `/api/adjuntos` y `/api/escritos/ingresar` (solo como borrador).
- Las novedades salen de "Entradas" del portal (`api.pjn.gov.ar/eventos`, despachos y notificaciones)
  más las listas "Relacionados" y "Favoritos" de Consultas por última actuación, que incluyen pases y
  escritos agregados. De una causa que no está en ninguna de las dos solo se ven despachos y notificaciones.
- Consultas no tiene API: el conector navega las páginas (`src/consultas.js`), de a una operación por
  vez y con una pausa entre pedidos para no cargar el sitio.
- Límites de la app: PDF hasta 20 MB por archivo, descripción hasta 180 caracteres.

## Limitaciones conocidas

- Lectura: solo causas del PJN en trámite vinculadas a tu usuario; no incluye JUSCABA, la solapa
  "Autorizado NE", intervinientes, vinculados ni actuaciones "históricas".
- El PJN anunció una versión nueva de Consultas. Cuando reemplace a la actual, hay que adaptar la lectura.
- Si el PJN vuelve obligatoria la verificación en dos pasos, el ingreso automático deja de funcionar.
- Dependencias que exigen "voces" en los adjuntos: no soportadas todavía (el conector avisa).
- Envío a un autorizador: no incluido.
- Si el PJN pide cambiar la contraseña o aceptar algo al ingresar, el login automático falla
  hasta que entres una vez a mano.
- Si el PJN cambia su API, el conector puede necesitar ajustes.
