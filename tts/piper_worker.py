"""Motor de voz: mantém o modelo Piper carregado e atende pedidos pela entrada padrão.

Protocolo (uma linha JSON por pedido/resposta):
  entrada: {"id": "abc", "texto": "Maria da Silva.", "arquivo": "/caminho/saida.wav"}
  saída:   {"id": "abc", "ok": true, "segundos": 1.8}
           {"id": "abc", "ok": false, "erro": "..."}
A primeira linha emitida é {"pronto": true} quando o modelo terminou de carregar.
"""
import json
import os
import sys
import time
import warnings
import wave

warnings.filterwarnings("ignore")

try:
    from piper_tts import PiperVoice
except ImportError:
    from piper import PiperVoice

try:
    from piper import SynthesisConfig
except ImportError:
    SynthesisConfig = None


def responder(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    modelo = sys.argv[1]
    velocidade = float(sys.argv[2]) if len(sys.argv) > 2 else 1.0
    voz = PiperVoice.load(modelo)
    config = None
    if SynthesisConfig is not None:
        config = SynthesisConfig(length_scale=velocidade)
    responder({"pronto": True})

    for linha in sys.stdin:
        linha = linha.strip()
        if not linha:
            continue
        pedido = {}
        try:
            pedido = json.loads(linha)
            inicio = time.time()
            temporario = pedido["arquivo"] + ".tmp"
            with wave.open(temporario, "wb") as saida:
                if config is not None:
                    voz.synthesize_wav(pedido["texto"], saida, syn_config=config)
                else:
                    voz.synthesize_wav(pedido["texto"], saida)
            os.replace(temporario, pedido["arquivo"])
            responder({"id": pedido.get("id"), "ok": True,
                       "segundos": round(time.time() - inicio, 2)})
        except Exception as erro:
            responder({"id": pedido.get("id"), "ok": False, "erro": str(erro)})


if __name__ == "__main__":
    main()
