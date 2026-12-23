"""BE-211 - Corre servidor.py con torch, soundfile y omnivoice falsos (el CI no los tiene).

Uso: python omnivoice_muestra.py <carpeta de servidor.py>. Imprime un JSON con lo que
paso en cada caso; las afirmaciones estan en test/omnivoice.test.js.
"""
import json
import os
import sys
import tempfile
import types

MB = 1024 * 1024
visto = {}


class Cuda:
    libre_mb = 0
    vaciadas = 0
    falla = False

    @staticmethod
    def is_available():
        return True

    @classmethod
    def mem_get_info(cls):
        if cls.falla:
            raise RuntimeError("driver")
        return cls.libre_mb * MB, 4096 * MB

    @staticmethod
    def memory_reserved():
        return 100 * MB

    @staticmethod
    def memory_allocated():
        return 40 * MB

    @classmethod
    def empty_cache(cls):
        cls.vaciadas += 1


class Tokenizador:
    def __init__(self):
        self.device = "cuda:0"
        self.viajes = []
        self.no_vuelve = False

    def to(self, destino):
        if self.no_vuelve and destino != "cpu":
            raise RuntimeError("sin memoria")
        self.device = destino
        self.viajes.append(destino)
        return self


class Modelo:
    def __init__(self):
        self.device = "cuda:0"
        self.audio_tokenizer = Tokenizador()
        self.procesadas = []
        self.falla = False

    @classmethod
    def from_pretrained(cls, *_, **__):
        return cls()

    def create_voice_clone_prompt(self, ref_audio, ref_text):
        self.procesadas.append(self.audio_tokenizer.device)
        if self.falla:
            raise ValueError("muestra rota")
        return ("prompt", ref_audio, ref_text)


class Buscador:
    """Anota USE_HUB_KERNELS en el momento en que alguien importa torch u omnivoice."""

    def find_spec(self, nombre, *_):
        if nombre not in ("torch", "omnivoice"):
            return None
        import importlib.machinery
        return importlib.machinery.ModuleSpec(nombre, self)

    def create_module(self, spec):
        visto[spec.name] = os.environ.get("USE_HUB_KERNELS")
        m = types.ModuleType(spec.name)
        if spec.name == "torch":
            m.cuda, m.float16, m.float32 = Cuda, "f16", "f32"
        else:
            m.OmniVoice = Modelo
        return m

    def exec_module(self, _):
        pass


class Info:
    duration = 0.0


def info(_):
    if Info.duration is None:
        raise RuntimeError("no es un wav")
    return Info


sys.meta_path.insert(0, Buscador())
sys.modules["soundfile"] = types.SimpleNamespace(info=info)
sys.path.insert(0, sys.argv[1])
import servidor  # noqa: E402

salida = {}
with tempfile.TemporaryDirectory() as d:
    ref = os.path.join(d, "ref.wav")
    open(ref, "wb").close()

    def caso(nombre, segundos, libre_mb, falla_memoria=False, falla_muestra=False, veces=1, variante=None,
             no_vuelve=False):
        Info.duration, Cuda.libre_mb, Cuda.falla, Cuda.vaciadas = segundos, libre_mb, falla_memoria, 0
        m = servidor.Motor("x")
        m._cargar()
        if variante:
            m.variante = variante
        m.modelo.falla = falla_muestra
        m.modelo.audio_tokenizer.no_vuelve = no_vuelve
        error = p = None
        for _ in range(veces):
            try:
                p = m._prompt(ref, "hola")
            except (ValueError, RuntimeError) as err:
                error = str(err)
        t = m.modelo.audio_tokenizer
        salida[nombre] = {"procesadas": m.modelo.procesadas, "viajes": t.viajes, "queda": t.device,
                          "vaciadas": Cuda.vaciadas, "error": error, "ok": p is not None}

    caso("poca", 15.5, 2000)
    caso("poca_falla", 15.5, 2000, falla_muestra=True)
    caso("no_vuelve", 15.5, 2000, no_vuelve=True)
    caso("no_vuelve_falla", 15.5, 2000, no_vuelve=True, falla_muestra=True)
    caso("sin_memoria", 3, 9000, falla_memoria=True)
    caso("sin_duracion", None, 9000)
    caso("sobra", 15.5, 9000)
    caso("cache", 15.5, 2000, veces=2)
    caso("cpu", 15.5, 0, variante="cpu")

salida["kernels"] = visto
decidir = getattr(servidor, "muestra_en_cpu", None)
salida["decidir"] = decidir and [decidir(8, 2000), decidir(15.5, 2000), decidir(15.5, 9000), decidir(None, 9000), decidir(3, None)]
print("RESULTADO " + json.dumps(salida))
