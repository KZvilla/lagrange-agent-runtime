"""
Servidor OmniVoice para lagrange (plan docs/future-implementations/FEAT/plan-omnivoice.md).

Segundo proveedor de voz, al lado de Voicebox: sintetiza clonando la muestra
de un perfil de Voicebox (Voicebox sigue siendo la fuente de verdad de las
voces). Corre con el Python del venv de OmniVoice
(%LOCALAPPDATA%\\lagrange-omnivoice\\venv), que instala `npm run omnivoice:install`.

Solo biblioteca estandar para el HTTP: el modo OMNIVOICE_FAKE=1 (sin torch ni
modelo, genera silencio) corre con cualquier Python, asi los tests no dependen
de que OmniVoice este instalado.

Ciclo de vida propio, sin --parent-pid: lo lanza el MCP desacoplado y vive
hasta que se apaga solo. Descarga el modelo tras `voicebox_idle_unload_minutes`
sin uso y se apaga tras `voicebox_idle_shutdown_minutes` sin modelo ni uso,
salvo que pin.json fije `omnivoice`.

Endpoints: GET /health, GET /models/status, POST /generate (sincrono),
POST /models/omnivoice/{load,muestra,unload}, POST /shutdown.
"""
import argparse
import hashlib
import json
import math
import os
import threading
import time
import uuid
import wave
from collections import OrderedDict
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# BE-211 - transformers 5.27 baja del Hub y usa solo unos aceleradores que piden
# triton, que no esta instalado: /generate daba 500. Va antes de importar torch
# (perezoso, en _cargar); quien la defina en su entorno, manda.
os.environ.setdefault("USE_HUB_KERNELS", "0")

HOME = os.environ.get("HOME") or os.environ.get("USERPROFILE") or os.path.expanduser("~")
LOCAL = os.environ.get("LOCALAPPDATA") or os.path.join(HOME, "AppData", "Local")
BASE = os.environ.get("OMNIVOICE_DIR") or os.path.join(LOCAL, "lagrange-omnivoice")
ESTADO_DIR = os.environ.get("LAGRANGE_VOICEBOX_DIR") or os.path.join(HOME, ".claude", "lagrange-voicebox")
CONFIG = os.path.join(HOME, ".claude", "antigravity.json")
FAKE = os.environ.get("OMNIVOICE_FAKE") == "1"
# BE-220 - Sube con cada cambio de este archivo: el plugin reemplaza al servidor que diga un numero menor, o ninguno. Lo exige
# test/be-220-servidor-de-voz.test.js. Node lee esta linea: tiene que seguir siendo `VERSION = <entero>`.
VERSION = 1
CICLO_S = float(os.environ.get("OMNIVOICE_CICLO_S") or 10)
SIZE_MB = 2400
SR = 24000
# BE-211 - Procesar la muestra en la placa pide unos 305 MB por segundo de audio
# (medido con 8 y 15,5 s), ademas del modelo ya cargado.
MUESTRA_MB_POR_S = 320
MUESTRA_MARGEN_MB = 300
# FEAT-271 - OmniVoice recomienda 32 pasos, y 16 para ir mas rapido. Con 12 se
# rompia el final de las frases: no bajar de 16.
PASOS = 32
PASOS_LIVIANO = 16
PARTE_TIPICA_S = 16
RAZON_ENTRA = 0.85
RAZON_SALE = 0.70
# BE-216 - A 16 pasos y con 0,7 de temperatura, las partes largas salian con otras voces y palabras inventadas.
MARGEN_PARTE = 0.85
SEGUIDA_S = 30          # la terminal pide la parte siguiente cuando empieza a sonar la anterior
CORTE_INTERNO_S = 30    # audio_chunk_threshold de OmniVoice: de ahi en mas corta el texto por dentro
TEMPERATURA = 0.7
TEMPERATURA_LIVIANO = 0.0
MUESTRAS_EN_DISCO = 32


def log(msg):
    print(f"[{datetime.now(timezone.utc).isoformat()}] [omnivoice {os.getpid()}] {msg}", flush=True)


def ahora_utc_sin_zona():
    # Mismo formato que Voicebox (ISO UTC sin zona): el MCP ya lo interpreta.
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat()


def leer_json(ruta, defecto):
    try:
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return defecto


def escribir_atomico(ruta, datos):
    tmp = f"{ruta}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(datos, f)
    os.replace(tmp, ruta)


def config_inactividad():
    cfg = leer_json(CONFIG, {})

    def minutos(clave, defecto):
        v = cfg.get(clave, defecto)
        return float(v) if isinstance(v, (int, float)) else float(defecto)

    temp = cfg.get("omnivoice_class_temperature")
    return {
        "unload_s": minutos("voicebox_idle_unload_minutes", 10) * 60,
        "shutdown_s": minutos("voicebox_idle_shutdown_minutes", 30) * 60,
        "class_temperature": float(temp) if isinstance(temp, (int, float)) else None,
        "liviano": cfg.get("omnivoice_liviano"),
    }


def son_medidas(*valores):
    try:
        return all(math.isfinite(x) and x > 0 for x in valores)
    except TypeError:
        return False


def costo_de(segundos, pasos, muestra_s, audio_s):
    """Generar cuesta pasos x (muestra + audio): esto es lo que sale cada uno. None si falta un dato."""
    if not son_medidas(segundos, pasos, muestra_s, audio_s):
        return None
    return segundos / (pasos * (muestra_s + audio_s))


def razon_de(segundos, pasos, muestra_s, audio_s):
    """FEAT-271 - Cuanto tardaria una parte tipica con todos los pasos, por segundo de audio.

    Se puede comparar entre partes de distinto largo y entre los dos modos.
    None si falta un dato.
    """
    costo = costo_de(segundos, pasos, muestra_s, audio_s)
    if costo is None:
        return None
    return PASOS * costo * (muestra_s + PARTE_TIPICA_S) / PARTE_TIPICA_S


def pasos_que_entran(costo, muestra_s, audio_s, disponible_s):
    """BE-216 - Los pasos que se terminan mientras suena la parte anterior, que dura `disponible_s`."""
    if not son_medidas(costo, muestra_s, audio_s, disponible_s) or audio_s > CORTE_INTERNO_S:
        return PASOS_LIVIANO
    entran = int(MARGEN_PARTE * disponible_s / (costo * (muestra_s + audio_s)))
    return max(PASOS_LIVIANO, min(PASOS, entran))


def es_lenta(lenta, razon):
    """Con dos umbrales: cerca del limite no va y viene en cada parte."""
    if razon is None:
        return lenta
    if razon > RAZON_ENTRA:
        return True
    return False if razon < RAZON_SALE else lenta


def es_liviano(modo, lenta):
    """`modo`: "siempre", "nunca" o cualquier otra cosa, que es automatico."""
    if modo in ("siempre", "nunca"):
        return modo == "siempre"
    return lenta


def pin_es_omnivoice():
    pin = leer_json(os.path.join(ESTADO_DIR, "pin.json"), None)
    return bool(pin and pin.get("model") == "omnivoice")


def muestra_en_cpu(segundos, libre_mb):
    """BE-211 - True si la muestra no entra en la placa, o si falta un dato para saberlo.

    Cuando no entra, Windows no da error: usa la RAM como memoria de video y
    /generate pasa los 90 s. En la CPU es mas lento, pero termina.
    """
    if segundos is None or libre_mb is None:
        return True
    return segundos * MUESTRA_MB_POR_S + MUESTRA_MARGEN_MB > libre_mb


def huella_de(ruta):
    """Tamano y fecha: alcanza para saber si un archivo cambio. None si no esta."""
    try:
        e = os.stat(ruta)
        return [e.st_size, e.st_mtime_ns]
    except OSError:
        return None


def borrar(ruta):
    try:
        os.remove(ruta)
    except OSError:
        pass


def podar_muestras(carpeta):
    rutas = [e.path for e in os.scandir(carpeta) if e.is_file() and e.name.endswith(".pt")]
    for ruta in sorted(rutas, key=os.path.getmtime, reverse=True)[MUESTRAS_EN_DISCO:]:
        borrar(ruta)


def segundos_de(ruta):
    try:
        import soundfile as sf
        return float(sf.info(ruta).duration)
    except Exception:  # noqa: BLE001 - sin duracion se decide por la CPU
        return None


def libre_en_placa_mb():
    """Lo libre en la placa mas lo que PyTorch ya reservo y no usa."""
    try:
        import torch
        libre = torch.cuda.mem_get_info()[0]
        return (libre + torch.cuda.memory_reserved() - torch.cuda.memory_allocated()) / (1024 * 1024)
    except Exception:  # noqa: BLE001 - sin el dato se decide por la CPU
        return None


class Motor:
    def __init__(self, models_dir):
        self.models_dir = models_dir
        self.lock = threading.Lock()          # una GPU, un modelo: se serializa
        self.modelo = None
        self.variante = None
        self.cargando = False                 # BE-214: ya ocupa la placa y todavia no hay modelo
        self.preparando = False               # FEAT-271: una muestra en curso no es inactividad
        self.prompts = OrderedDict()          # LRU de VoiceClonePrompt por voz
        self.generando = False
        self.generando_desde = None
        self.lenta = False                    # FEAT-271: lo ultimo medido; sobrevive a descargar el modelo
        self.costo = None                     # BE-216: el de la ultima parte
        self.previa = None                    # BE-216: (cuando termino, segundos de audio) de la ultima parte
        self.ultimo_uso = time.time()

    def _cargar(self):
        self.cargando = True
        try:
            self._cargar_pesos()
        finally:
            self.ultimo_uso = time.time()  # la espera no cuenta como inactividad
            self.cargando = False

    def _cargar_pesos(self):
        if FAKE:
            # Para los tests: una carga que tarda, o que falla.
            time.sleep(float(os.environ.get("OMNIVOICE_FAKE_CARGA_S") or 0))
            if os.environ.get("OMNIVOICE_FAKE_CARGA_FALLA"):
                raise RuntimeError("carga rota")
            self.modelo, self.variante = "fake", "fake"
            return
        import torch
        from omnivoice import OmniVoice
        cuda = torch.cuda.is_available()
        self.modelo = OmniVoice.from_pretrained(
            self.models_dir, device_map="cuda:0" if cuda else "cpu",
            dtype=torch.float16 if cuda else torch.float32)
        self.variante = "cuda" if cuda else "cpu"
        log(f"Modelo cargado ({self.variante}).")

    def cargar(self):
        """FEAT-056 — Carga los pesos sin generar (el botón "Preparar voz").

        Bajo el mismo lock que `generar`: nunca carga en medio de una
        generación. Reinicia el reloj de inactividad, que es lo único que
        mira la descarga automática.
        """
        # BE-214 - Si el lock lo tiene un /generate que ya cargo el modelo, no
        # hay nada que esperar: la generacion puede pasar el plazo del cliente.
        while not self.lock.acquire(timeout=0.5):
            if self.generando and self.modelo is not None:
                self.ultimo_uso = time.time()
                return {"loaded": True, "already": True, "seconds": 0}
        try:
            t0 = time.time()
            ya = self.modelo is not None
            if not ya:
                self._cargar()
            self.ultimo_uso = time.time()
            return {"loaded": True, "already": ya, "seconds": round(time.time() - t0, 2)}
        finally:
            self.lock.release()

    def preparar_muestra(self, ref_audio, ref_text):
        """FEAT-271 - Deja lista la muestra con el modelo ya cargado, antes de /generate y fuera de su plazo.

        Si se esta generando no espera: /generate la busca igual, en memoria o en el disco.
        """
        while not self.lock.acquire(timeout=0.5):
            if self.generando:
                return {"lista": False}
        try:
            if self.modelo is None:
                return {"lista": False}
            self.preparando = True
            self._prompt(ref_audio, ref_text)
            return {"lista": True}
        finally:
            self.ultimo_uso = time.time()
            self.preparando = False
            self.lock.release()

    def descargar(self, motivo):
        with self.lock:
            if self.modelo is None:
                return False
            self.modelo = None
            self.prompts.clear()
            if not FAKE:
                import gc
                import torch
                gc.collect()
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            log(f"Modelo descargado ({motivo}).")
            return True

    def _prompt(self, ref_audio, ref_text):
        clave = (ref_audio, os.path.getmtime(ref_audio), ref_text or "")
        if clave in self.prompts:
            self.prompts.move_to_end(clave)
            return self.prompts[clave]
        p = clave if FAKE else self._muestra_en_disco(ref_audio, ref_text)
        self.prompts[clave] = p
        while len(self.prompts) > 8:
            self.prompts.popitem(last=False)
        return p

    def _muestra_en_disco(self, ref_audio, ref_text):
        """FEAT-271 - Procesada una vez, queda en el disco. Si el disco falla, se procesa como siempre."""
        ruta = self._ruta_de_muestra(ref_audio, ref_text)
        if ruta and os.path.isfile(ruta):
            try:
                from omnivoice import VoiceClonePrompt
                return VoiceClonePrompt.load(ruta)
            except Exception as err:  # noqa: BLE001 - rota o de otra version: se rehace
                log(f"La muestra guardada no sirve y se procesa de nuevo: {err}")
                borrar(ruta)
        p = self._procesar_muestra(ref_audio, ref_text)
        if ruta:
            tmp = f"{ruta}.{os.getpid()}.tmp"
            try:
                os.makedirs(os.path.dirname(ruta), exist_ok=True)
                p.save(tmp)
                os.replace(tmp, ruta)
                podar_muestras(os.path.dirname(ruta))
            except Exception as err:  # noqa: BLE001 - guardarla es una mejora, no una condicion
                log(f"No se pudo guardar la muestra: {err}")
                borrar(tmp)
        return p

    def _ruta_de_muestra(self, ref_audio, ref_text):
        try:
            import importlib.metadata
            try:
                version = importlib.metadata.version("omnivoice")
            except importlib.metadata.PackageNotFoundError:
                version = "?"
            datos = [os.path.abspath(ref_audio), huella_de(ref_audio), ref_text or "", version,
                     huella_de(os.path.join(self.models_dir, "audio_tokenizer", "model.safetensors"))]
            nombre = hashlib.sha256(json.dumps(datos).encode("utf-8")).hexdigest()
            return os.path.join(BASE, "muestras", f"{nombre}.pt")
        except Exception as err:  # noqa: BLE001 - sin clave no hay cache, pero hay voz
            log(f"No se pudo identificar la muestra: {err}")
            return None

    def _segundos_de_muestra(self, prompt):
        try:
            return prompt.ref_audio_tokens.shape[-1] / self.modelo.audio_tokenizer.config.frame_rate
        except (AttributeError, TypeError, ZeroDivisionError):
            return None

    def _pasos(self, modo, texto, prompt):
        if not es_liviano(modo, self.lenta):
            return PASOS
        # Sin una parte recien hecha es el comienzo de una lectura: mas pasos solo la atrasarian.
        if modo == "siempre" or not self.previa or time.time() - self.previa[0] > SEGUIDA_S:
            return PASOS_LIVIANO
        try:
            cuadros = prompt.ref_audio_tokens.shape[-1]
            estimado = self.modelo.duration_estimator.estimate_duration(texto, prompt.ref_text, cuadros)
            audio_s = estimado / self.modelo.audio_tokenizer.config.frame_rate
        except Exception as err:  # noqa: BLE001 - sin la estimacion hay voz igual, con los pasos de siempre
            log(f"No se pudo estimar cuanto dura la parte: {err}")
            return PASOS_LIVIANO
        return pasos_que_entran(self.costo, self._segundos_de_muestra(prompt), audio_s, self.previa[1])

    def _medir(self, segundos, pasos, prompt, audio_s, modo):
        muestra_s = self._segundos_de_muestra(prompt)
        self.costo = costo_de(segundos, pasos, muestra_s, audio_s)
        self.previa = (time.time(), audio_s)
        razon = razon_de(segundos, pasos, muestra_s, audio_s)
        antes, self.lenta = self.lenta, es_lenta(self.lenta, razon)
        if es_liviano(modo, antes) != es_liviano(modo, self.lenta):
            log(f"Modo liviano {'prendido' if self.lenta else 'apagado'}: a calidad normal, "
                f"generar lleva {razon:.2f} s por segundo de audio.")

    def _procesar_muestra(self, ref_audio, ref_text):
        def procesar():
            return self.modelo.create_voice_clone_prompt(ref_audio=ref_audio, ref_text=ref_text or None)

        if self.variante != "cuda":
            return procesar()
        import torch
        segundos, libre_mb = segundos_de(ref_audio), libre_en_placa_mb()
        en_cpu = muestra_en_cpu(segundos, libre_mb)
        log(f"Muestra de {'?' if segundos is None else round(segundos, 1)} s, "
            f"{'?' if libre_mb is None else round(libre_mb)} MB libres: se procesa en la {'CPU' if en_cpu else 'placa'}.")
        tokenizador = self.modelo.audio_tokenizer
        try:
            if en_cpu:
                tokenizador.to("cpu")
            return procesar()
        finally:
            if en_cpu:
                self._volver_a_la_placa(tokenizador)
            # Sin esto el pico queda reservado y le falta a Voicebox.
            torch.cuda.empty_cache()

    def _volver_a_la_placa(self, tokenizador):
        try:
            tokenizador.to(self.modelo.device)
        except Exception as err:  # noqa: BLE001 - otro programa lleno la placa mientras tanto
            # Entero en la CPU tambien decodifica; un error aca taparia el resultado.
            log(f"El tokenizador se queda en la CPU: {err}")
            tokenizador.to("cpu")

    def generar(self, texto, ref_audio, ref_text, class_temperature=None):
        """`class_temperature`: None usa la del ajuste, y sin ajuste la del modo (BE-216)."""
        os.makedirs(os.path.join(BASE, "generations"), exist_ok=True)
        with self.lock:
            self.generando = True
            self.generando_desde = ahora_utc_sin_zona()
            t0 = time.time()
            try:
                if self.modelo is None:
                    self._cargar()
                cfg = config_inactividad()
                modo = cfg["liviano"]
                liviano = es_liviano(modo, self.lenta)
                temperatura = class_temperature if class_temperature is not None else cfg["class_temperature"]
                if temperatura is None:
                    temperatura = TEMPERATURA_LIVIANO if liviano else TEMPERATURA
                pasos = PASOS_LIVIANO if liviano else PASOS
                gen_id = str(uuid.uuid4())
                destino = os.path.join(BASE, "generations", f"{gen_id}.wav")
                if FAKE:
                    time.sleep(float(os.environ.get("OMNIVOICE_FAKE_GENERA_S") or 0))
                    muestras = int(SR * 0.5)
                    with wave.open(destino, "wb") as w:
                        w.setnchannels(1)
                        w.setsampwidth(2)
                        w.setframerate(SR)
                        w.writeframes(b"\x00\x00" * muestras)
                    duracion = muestras / SR
                else:
                    import soundfile as sf
                    prompt = self._prompt(ref_audio, ref_text)
                    pasos = self._pasos(modo, texto, prompt)
                    t1 = time.perf_counter()
                    audio = self.modelo.generate(text=texto, voice_clone_prompt=prompt, num_step=pasos,
                                                 class_temperature=temperatura)[0]
                    tardo = time.perf_counter() - t1
                    duracion = len(audio) / SR
                    sf.write(destino, audio, SR)
                    self._medir(tardo, pasos, prompt, duracion, modo)
                return {"id": gen_id, "audio_path": destino, "duration": round(duracion, 2),
                        "seconds": round(time.time() - t0, 2), "pasos": pasos, "temperatura": temperatura}
            finally:
                # En un finally: un hilo que falla nunca deja `generando` colgado.
                self.ultimo_uso = time.time()
                self.generando = False
                self.generando_desde = None

    def estado_modelos(self):
        return {
            "models": [{"model_name": "omnivoice", "loaded": self.modelo is not None,
                        "downloaded": True, "size_mb": SIZE_MB}],
            "cargando": self.cargando,
            "generando": self.generando,
            "generando_desde": self.generando_desde,
            "liviano": es_liviano(config_inactividad()["liviano"], self.lenta),
        }


class Handler(BaseHTTPRequestHandler):
    motor = None
    servidor = None
    puerto = None

    def log_message(self, *_):
        pass

    def _json(self, codigo, datos):
        cuerpo = json.dumps(datos).encode("utf-8")
        try:
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(cuerpo)))
            self.end_headers()
            self.wfile.write(cuerpo)
        except ConnectionError:
            # BE-214 - Se canso de esperar. Lo pedido esta hecho igual: no es un fallo.
            log(f"{self.path}: el cliente corto antes de la respuesta.")
            self.close_connection = True

    def _cuerpo(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return None

    def do_GET(self):
        if self.path == "/health":
            return self._json(200, {"status": "healthy", "backend": "omnivoice", "version": VERSION,
                                    "variant": self.motor.variante or ("fake" if FAKE else None),
                                    "model_loaded": self.motor.modelo is not None})
        if self.path == "/models/status":
            return self._json(200, self.motor.estado_modelos())
        return self._json(404, {"detail": "no existe"})

    def do_POST(self):
        if self.path == "/generate":
            datos = self._cuerpo()
            if not datos or not str(datos.get("text") or "").strip():
                return self._json(400, {"detail": "falta text"})
            ref = datos.get("ref_audio")
            if not ref or not os.path.isfile(ref):
                return self._json(400, {"detail": f"la muestra no existe: {ref}"})
            temp = datos.get("class_temperature")
            temp = float(temp) if isinstance(temp, (int, float)) else None
            try:
                hecho = self.motor.generar(str(datos["text"]), ref, datos.get("ref_text"), temp)
            except Exception as err:  # noqa: BLE001 — se informa al cliente, no se cae el server
                log(f"/generate falló: {err}")
                return self._json(500, {"detail": str(err)})
            return self._json(200, hecho)
        if self.path == "/models/omnivoice/load":
            try:
                hecho = self.motor.cargar()
            except Exception as err:  # noqa: BLE001 — se informa al cliente, no se cae el server
                log(f"/models/omnivoice/load falló: {err}")
                return self._json(500, {"detail": str(err)})
            return self._json(200, hecho)
        if self.path == "/models/omnivoice/muestra":
            datos = self._cuerpo() or {}
            ref = datos.get("ref_audio")
            if not ref or not os.path.isfile(ref):
                return self._json(400, {"detail": f"la muestra no existe: {ref}"})
            try:
                hecho = self.motor.preparar_muestra(ref, datos.get("ref_text"))
            except Exception as err:  # noqa: BLE001 — se informa al cliente, no se cae el server
                log(f"/models/omnivoice/muestra falló: {err}")
                return self._json(500, {"detail": str(err)})
            return self._json(200, hecho)
        if self.path == "/models/omnivoice/unload":
            return self._json(200, {"unloaded": self.motor.descargar("pedido")})
        if self.path == "/tocar":
            # BE-043 — "Voy a usarte": reinicia el reloj de inactividad sin
            # cargar nada ni tomar el lock. /health no lo hace a propósito: un
            # sondeo no tiene que mantener vivo el server.
            self.motor.ultimo_uso = time.time()
            return self._json(200, {"ok": True, "loaded": self.motor.modelo is not None})
        if self.path == "/shutdown":
            datos = self._cuerpo()
            if isinstance(datos, dict) and datos.get("si_libre") is True:
                # BE-220 - Con el lock tomado nada nuevo empieza antes de cerrar.
                if not self.motor.lock.acquire(blocking=False):
                    return self._json(409, {"detail": "ocupado"})
                try:
                    self._json(200, {"message": "Shutting down..."})
                    threading.Thread(target=apagar_libre, args=(self.motor,), daemon=True).start()
                except Exception:
                    self.motor.lock.release()
                    raise
                return None
            self._json(200, {"message": "Shutting down..."})
            threading.Thread(target=apagar, args=("pedido",), daemon=True).start()
            return None
        return self._json(404, {"detail": "no existe"})


def escribir_estado(motor, puerto, cfg):
    liberan = None
    if motor.modelo is not None and not pin_es_omnivoice():
        restante = cfg["unload_s"] - (time.time() - motor.ultimo_uso)
        liberan = max(0, int((restante + 59) // 60))
    try:
        os.makedirs(ESTADO_DIR, exist_ok=True)
        escribir_atomico(os.path.join(ESTADO_DIR, "omnivoice-estado.json"), {
            "actualizado": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "pid": os.getpid(), "puerto": puerto, "cargado": motor.modelo is not None,
            "variante": motor.variante, "pin": pin_es_omnivoice(), "liberaEnMin": liberan,
        })
    except OSError as err:
        log(f"No se pudo escribir el estado: {err}")


def apagar(motivo):
    log(f"Termino: {motivo}.")
    try:
        os.remove(os.path.join(ESTADO_DIR, "omnivoice-estado.json"))
    except OSError:
        pass
    Handler.servidor.shutdown()


def apagar_libre(motor):
    """BE-220 - Llega con el lock del motor tomado. Si no se puede apagar, lo suelta y se sigue sirviendo."""
    try:
        apagar("lo reemplaza uno mas nuevo")
    except Exception:
        motor.lock.release()
        raise


def vigilar(motor, puerto):
    while True:
        time.sleep(CICLO_S)
        cfg = config_inactividad()
        fijado = pin_es_omnivoice()
        if motor.cargando:
            continue  # BE-214: apagarse o descargar a mitad de una carga la perdia
        # FEAT-271: primero si esta ocupado y despues la hora: al terminar se anota el uso antes de quedar libre.
        ocupado = motor.generando or motor.preparando
        inactivo = time.time() - motor.ultimo_uso
        if motor.modelo is not None and not ocupado and not fijado and inactivo > cfg["unload_s"]:
            motor.descargar(f"sin uso hace {int(inactivo)} s")
        if (motor.modelo is None and not ocupado and not fijado
                and cfg["shutdown_s"] > 0 and inactivo > cfg["shutdown_s"]):
            apagar(f"sin uso hace {int(inactivo)} s")
            return
        escribir_estado(motor, puerto, cfg)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=17494)
    ap.add_argument("--models-dir", default=os.path.join(BASE, "models", "OmniVoice"))
    args = ap.parse_args()

    motor = Motor(args.models_dir)
    Handler.motor = motor
    Handler.puerto = args.port
    servidor = ThreadingHTTPServer((args.host, args.port), Handler)
    Handler.servidor = servidor
    threading.Thread(target=vigilar, args=(motor, args.port), daemon=True).start()
    escribir_estado(motor, args.port, config_inactividad())
    log(f"Escuchando en {args.host}:{args.port}{' (FAKE)' if FAKE else ''}.")
    servidor.serve_forever()


if __name__ == "__main__":
    main()
