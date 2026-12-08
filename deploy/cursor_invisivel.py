"""Cria um tema de cursor transparente (~/.icons/invisivel) para esconder o ponteiro no painel."""
import os, struct, sys

destino = os.path.expanduser(sys.argv[1] if len(sys.argv) > 1 else "~/.icons/invisivel")
os.makedirs(os.path.join(destino, "cursors"), exist_ok=True)

tamanho = 24
img = struct.pack("<IIIIIIIII", 36, 0xFFFD0002, tamanho, 1, 1, 1, 0, 0, 0) + struct.pack("<I", 0)
arq = b"Xcur" + struct.pack("<III", 16, 0x10000, 1) + struct.pack("<III", 0xFFFD0002, tamanho, 28) + img

nomes = ["default", "left_ptr", "arrow", "pointer", "hand2", "text", "xterm", "wait", "watch", "progress",
         "crosshair", "move", "grab", "grabbing", "not-allowed", "help", "context-menu", "cell", "all-scroll",
         "col-resize", "row-resize", "ns-resize", "ew-resize", "nesw-resize", "nwse-resize", "top_left_arrow"]
for n in nomes:
    with open(os.path.join(destino, "cursors", n), "wb") as f:
        f.write(arq)
with open(os.path.join(destino, "index.theme"), "w") as f:
    f.write("[Icon Theme]\nName=invisivel\n")
print("tema de cursor criado em", destino)
