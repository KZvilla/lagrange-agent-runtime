/**
 * FEAT-024 — Cliente MCP del servicio de memoria (`mcp-memory`), para la memoria profunda de las almas
 * (`almas/profunda.js`). BE-192 — Lo de los agentes (rehidratar y cerrar sesiones) se retiró en 4.0.0 con ellos.
 *
 * Regla de oro: no lanza. Un servicio caido devuelve `null` y deja el motivo en `ultimoError`.
 *
 * Transporte: Streamable HTTP (MCP 2024-11-05). El servicio responde tanto
 * `application/json` como `text/event-stream` segun el momento, asi que se
 * parsean los dos.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TIMEOUT_MS_POR_DEFECTO = 8000;
const NOMBRE_SERVIDOR = 'mcp-memory';

/**
 * Descubre donde vive el servicio de memoria.
 *
 * Prioridad:
 *   1. Variables de entorno (LAGRANGE_MEMORY_URL / LAGRANGE_MEMORY_TOKEN).
 *   2. ~/.gemini/config/mcp_config.json, que es donde agy ya lo tiene
 *      configurado. Se lee, no se escribe: es infraestructura del usuario.
 *
 * El token vive solo en memoria del proceso. No se persiste ni se loguea.
 */
function descubrirConfig(homeDir = os.homedir()) {
  if (process.env.LAGRANGE_MEMORY_URL) {
    const headers = {};
    if (process.env.LAGRANGE_MEMORY_TOKEN) {
      headers.Authorization = `Bearer ${process.env.LAGRANGE_MEMORY_TOKEN}`;
    }
    return { url: process.env.LAGRANGE_MEMORY_URL, headers, origen: 'env' };
  }

  const rutaConfig = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
  let crudo;
  try {
    crudo = fs.readFileSync(rutaConfig, 'utf8');
  } catch {
    return null;
  }

  let datos;
  try {
    datos = JSON.parse(crudo);
  } catch {
    return null;
  }

  const entrada = datos && datos.mcpServers && datos.mcpServers[NOMBRE_SERVIDOR];
  if (!entrada) return null;

  // El servicio se declara con `url` (y a veces `serverUrl`, como voicebox).
  const url = entrada.url || entrada.serverUrl;
  if (!url || !/^https?:\/\//i.test(url)) return null;

  return { url, headers: { ...(entrada.headers || {}) }, origen: rutaConfig };
}

/**
 * El transporte devuelve JSON plano o un stream SSE con `data:` por linea.
 * Se acepta cualquiera de los dos en vez de asumir uno: cual llega depende
 * del Accept negociado y de la version del servicio.
 */
function parsearCuerpo(texto) {
  const limpio = (texto || '').trim();
  if (!limpio) return null;

  if (limpio.startsWith('{')) {
    try { return JSON.parse(limpio); } catch { return null; }
  }

  for (const linea of limpio.split(/\r?\n/)) {
    if (!linea.startsWith('data:')) continue;
    const carga = linea.slice(5).trim();
    if (!carga || carga === '[DONE]') continue;
    try { return JSON.parse(carga); } catch { /* seguir buscando */ }
  }
  return null;
}

/**
 * Una sesion MCP contra el servicio. Se abre por pedido y se descarta: mantener
 * la sesion viva no compensa la complejidad de invalidarla.
 */
class ClienteMemoria {
  constructor(config, opciones = {}) {
    this.config = config;
    this.timeoutMs = opciones.timeoutMs || TIMEOUT_MS_POR_DEFECTO;
    this.sessionId = null;
    this.siguienteId = 1;
    this.inicializado = false;
    this.ultimoError = null;
  }

  async _post(cuerpo) {
    const controlador = new AbortController();
    const reloj = setTimeout(() => controlador.abort(), this.timeoutMs);
    try {
      const cabeceras = {
        'content-type': 'application/json',
        // Pedir los dos formatos: el servicio elige.
        accept: 'application/json, text/event-stream',
        ...this.config.headers
      };
      if (this.sessionId) cabeceras['mcp-session-id'] = this.sessionId;

      const respuesta = await fetch(this.config.url, {
        method: 'POST',
        headers: cabeceras,
        body: JSON.stringify(cuerpo),
        signal: controlador.signal
      });

      const nuevaSesion = respuesta.headers.get('mcp-session-id');
      if (nuevaSesion) this.sessionId = nuevaSesion;

      if (!respuesta.ok) {
        this.ultimoError = `HTTP ${respuesta.status}`;
        return null;
      }

      return parsearCuerpo(await respuesta.text());
    } catch (err) {
      this.ultimoError = err.name === 'AbortError'
        ? `sin respuesta en ${this.timeoutMs}ms`
        : err.message;
      return null;
    } finally {
      clearTimeout(reloj);
    }
  }

  async inicializar() {
    if (this.inicializado) return true;
    const res = await this._post({
      jsonrpc: '2.0',
      id: this.siguienteId++,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'lagrange', version: '1.0.0' }
      }
    });
    if (!res || !res.result) return false;
    this.inicializado = true;
    return true;
  }

  async llamar(nombreTool, argumentos) {
    if (!(await this.inicializar())) return null;
    const res = await this._post({
      jsonrpc: '2.0',
      id: this.siguienteId++,
      method: 'tools/call',
      params: { name: nombreTool, arguments: argumentos }
    });
    if (!res) return null;
    if (res.error) {
      this.ultimoError = res.error.message || 'error del servicio';
      return null;
    }
    return res.result || null;
  }
}

/** Aplana el `content` de un resultado MCP a texto plano. */
function textoDeResultado(resultado) {
  if (!resultado || !Array.isArray(resultado.content)) return '';
  return resultado.content
    .filter(c => c && c.type === 'text' && typeof c.text === 'string')
    .map(c => c.text)
    .join('\n')
    .trim();
}

module.exports = { ClienteMemoria, descubrirConfig, textoDeResultado };
