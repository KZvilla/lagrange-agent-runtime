"""FEAT-271 - servidor.py con torch y omnivoice falsos: el modo liviano y la muestra en disco.

Uso: python omnivoice_liviano.py <carpeta de servidor.py>, con OMNIVOICE_DIR y HOME en carpetas de prueba. Imprime un
JSON con lo que paso; las afirmaciones estan en test/omnivoice.test.js.
"""
import json
import os
import sys
import threading
import time as reloj_real
import types

estado = {"version": "0.2.1", "tarda": 1.0, "audio_s": 16.0, "ahora": 0.0, "guarda": True}


class Prompt:
    procesadas = 0
    cargadas = 0

    def __init__(self, texto):
        self.texto = texto
        self.ref_audio_tokens = types.SimpleNamespace(shape=(8, 390))  # 15,6 s a 25 por segundo

    def save(self, ruta):
        if not estado["guarda"]:
            raise OSError("disco lleno")
        with open(ruta, "w", encoding="utf-8") as f:
            f.write("ok:" + (self.texto or ""))

    @classmethod
    def load(cls, ruta):
        with open(ruta, encoding="utf-8") as f:
            texto = f.read()
        if not texto.startswith("ok:"):
            raise ValueError("ilegible")
        cls.cargadas += 1
        return cls(texto[3:])


class Modelo:
    device = "cpu"

    def __init__(self):
        self.audio_tokenizer = types.SimpleNamespace(config=types.SimpleNamespace(frame_rate=25))

    @classmethod
    def from_pretrained(cls, *_, **__):
        return cls()

    def create_voice_clone_prompt(self, ref_audio, ref_text):
        Prompt.procesadas += 1
        estado.get("al_procesar", lambda: None)()
        if ref_text == "rota":
            raise ValueError("muestra rota")
        return Prompt(ref_text)

    def generate(self, num_step, **_):
        pasos.append(num_step)
        estado["ahora"] += estado["tarda"] * num_step / 32
        return [range(int(estado["audio_s"] * 24000))]


pasos = []
sys.modules["torch"] = types.SimpleNamespace(
    float16="f16", float32="f32",
    cuda=types.SimpleNamespace(is_available=lambda: False, empty_cache=lambda: None))
sys.modules["omnivoice"] = types.SimpleNamespace(OmniVoice=Modelo, VoiceClonePrompt=Prompt)
sys.modules["soundfile"] = types.SimpleNamespace(write=lambda *_: None)
import importlib.metadata  # noqa: E402
importlib.metadata.version = lambda _: estado["version"]
sys.path.insert(0, sys.argv[1])
import servidor  # noqa: E402

registro = []
servidor.log = registro.append
servidor.time = types.SimpleNamespace(time=reloj_real.time, sleep=reloj_real.sleep, perf_counter=lambda: estado["ahora"])
sv = servidor
salida = {}

# --- la decision, con lo medido el 2026-12-23 (segundos, pasos, muestra, audio)
medidas = {"silent_largo": (17.39, 32, 15.5, 16.6), "silent_corto": (11.61, 32, 15.5, 6.9), "silent_16": (8.59, 16, 15.5, 16.6),
           "perf_largo": (9.51, 32, 15.5, 16.6), "perf_corto": (6.52, 32, 15.5, 6.9), "perf_16": (4.85, 16, 15.5, 16.6)}
salida["razones"] = {k: sv.razon_de(*v) for k, v in medidas.items()}
salida["descartadas"] = [sv.razon_de(1, 32, 15, 0), sv.razon_de(1, 32, None, 5), sv.razon_de(0, 32, 15, 5),
                         sv.razon_de(float("nan"), 32, 15, 5), sv.razon_de(float("inf"), 32, 15, 5), sv.razon_de(1, 32, 15, float("inf"))]
salida["banda"] = [sv.es_lenta(False, 0.8), sv.es_lenta(True, 0.8), sv.es_lenta(False, 0.86), sv.es_lenta(True, 0.69),
                   sv.es_lenta(True, None), sv.es_lenta(False, None)]
salida["pasos_para"] = [sv.pasos_para(m, l) for m in (None, "siempre", "nunca", "cualquiera", 3) for l in (False, True)]

# --- el motor
ref = os.path.join(os.environ["OMNIVOICE_DIR"], "ref.wav")
with open(ref, "wb") as f:
    f.write(b"x" * 10)
carpeta = os.path.join(os.environ["OMNIVOICE_DIR"], "muestras")
config = os.path.join(os.environ["HOME"], ".claude", "antigravity.json")


def modo(valor):
    with open(config, "w", encoding="utf-8") as f:
        json.dump({} if valor is None else {"omnivoice_liviano": valor}, f)


def genera(m, tarda):
    estado["tarda"] = tarda
    return m.generar("hola", ref, "hola", 0.7)["pasos"]


modo(None)
m = sv.Motor("x")
uso = [genera(m, 17), m.estado_modelos()["liviano"], genera(m, 17)]
m.descargar("prueba")
uso += [genera(m, 17), genera(m, 9), m.estado_modelos()["liviano"], genera(m, 9)]
salida["motor"] = uso
salida["registro"] = [x for x in registro if x.startswith("Modo liviano")]
modo("siempre")
salida["siempre"] = [genera(m, 9), m.estado_modelos()["liviano"]]
modo("nunca")
salida["nunca"] = [genera(m, 17), genera(m, 17), m.estado_modelos()["liviano"]]
salida["pasos_al_modelo"] = pasos

# --- la muestra en disco
modo(None)


def otra(texto="hola"):
    """Un servidor nuevo: devuelve cuantas veces proceso y cuantas cargo."""
    antes = (Prompt.procesadas, Prompt.cargadas)
    n = sv.Motor("x")
    n._cargar()
    r = n.preparar_muestra(ref, texto)
    return [Prompt.procesadas - antes[0], Prompt.cargadas - antes[1], r["lista"]]


disco = {"segunda": otra(), "otro_texto": otra("chau"), "otro_texto_de_nuevo": otra("chau")}
os.utime(ref, (1, 1))
disco["otra_fecha"] = otra()
estado["version"] = "0.3.0"
disco["otra_version"] = otra()
rutas = [os.path.join(carpeta, x) for x in os.listdir(carpeta)]
for r in rutas:
    with open(r, "w", encoding="utf-8") as f:
        f.write("basura")
disco["rota"] = otra()
disco["rota_rehecha"] = otra()
estado["guarda"] = False
disco["sin_guardar"] = otra("no entra")
disco["temporales"] = [x for x in os.listdir(carpeta) if x.endswith(".tmp")]
estado["guarda"] = True
ajeno = os.path.join(carpeta, "notas.txt")
with open(ajeno, "w", encoding="utf-8") as f:
    f.write("no tocar")
os.utime(ajeno, (1, 1))
for i in range(40):
    otra(f"voz {i}")
disco["quedan"] = len([x for x in os.listdir(carpeta) if x.endswith(".pt")])
disco["ajeno"] = os.path.exists(ajeno)
disco["ultima_queda"] = otra("voz 39")
salida["disco"] = disco

n = sv.Motor("x")
salida["sin_modelo"] = n.preparar_muestra(ref, "hola")
n._cargar()
try:
    n.preparar_muestra(ref, "rota")
    salida["rota"] = None
except ValueError as err:
    salida["rota"] = str(err)
salida["libre_despues"] = n.lock.acquire(blocking=False)
n.generando = True
t0 = reloj_real.time()
salida["generando"] = [n.preparar_muestra(ref, "hola"), reloj_real.time() - t0 < 3]

# --- una muestra mas larga que el plazo de inactividad: el modelo sigue cargado, y despues si se descarga
with open(config, "w", encoding="utf-8") as f:
    json.dump({"voicebox_idle_unload_minutes": 0.01, "voicebox_idle_shutdown_minutes": 0}, f)  # 0,6 s
sv.CICLO_S = 0.05
n = sv.Motor("x")
n._cargar()
descargas = []  # en cada pedido de descarga, si habia una muestra en curso
descargar = n.descargar
n.descargar = lambda motivo: (descargas.append(n.preparando), descargar(motivo))


def vigilada():
    threading.Thread(target=sv.vigilar, args=(n, 0), daemon=True).start()
    reloj_real.sleep(1.5)


estado["al_procesar"] = vigilada
lista = n.preparar_muestra(ref, "larga")["lista"]
limite = reloj_real.time() + 10
while n.modelo is not None and reloj_real.time() < limite:
    reloj_real.sleep(0.05)
salida["inactividad"] = [lista, descargas, n.modelo is None]
print("RESULTADO " + json.dumps(salida))
