"""BE-220 - `/shutdown` con `si_libre`, con el Handler de verdad y un motor FAKE. Imprime un JSON con lo que paso."""
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

os.environ["OMNIVOICE_FAKE"] = "1"
sys.path.insert(0, sys.argv[1])
import servidor  # noqa: E402

MUESTRA = os.path.abspath(__file__)
motor = servidor.Motor("no-hace-falta")
httpd = servidor.ThreadingHTTPServer(("127.0.0.1", 0), servidor.Handler)
servidor.Handler.motor = motor
servidor.Handler.servidor = httpd
url = f"http://127.0.0.1:{httpd.server_address[1]}"
hilo = threading.Thread(target=httpd.serve_forever, daemon=True)
hilo.start()


def pedir(ruta, cuerpo=None):
    req = urllib.request.Request(url + ruta, data=json.dumps(cuerpo or {}).encode(), method="POST")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read())


salida = {}
motor.cargar()
real = motor._prompt
entro = threading.Event()


def lento(*a):
    entro.set()
    time.sleep(0.8)
    return real(*a)


motor._prompt = lento
hecho = {}
preparar = threading.Thread(target=lambda: hecho.update(r=pedir("/models/omnivoice/muestra", {"ref_audio": MUESTRA})))
preparar.start()
entro.wait(5)
salida["preparando"] = pedir("/shutdown", {"si_libre": True})[0]
preparar.join()
salida["muestra"] = hecho["r"]
motor._prompt = real

# El apagado falla: el lock se suelta y se sigue sirviendo.
threading.excepthook = lambda _: None
apagar = servidor.apagar


def roto(_):
    raise RuntimeError("no se pudo")


servidor.apagar = roto
salida["roto"] = pedir("/shutdown", {"si_libre": True})[0]
time.sleep(0.3)
salida["libre_despues"] = motor.lock.acquire(timeout=2)
if salida["libre_despues"]:
    motor.lock.release()
salida["sirve"] = pedir("/models/omnivoice/load")[0]

servidor.apagar = apagar
salida["libre"] = pedir("/shutdown", {"si_libre": True})[0]
salida["lock_tomado"] = not motor.lock.acquire(blocking=False)
hilo.join(5)
salida["termino"] = not hilo.is_alive()
print(json.dumps(salida))
