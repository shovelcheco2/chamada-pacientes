# Chamada de Pacientes

[![Licença](https://img.shields.io/badge/licen%C3%A7a-MIT-green)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2020-informational)](#requisitos)
[![Raspberry Pi](https://img.shields.io/badge/Raspberry%20Pi-3B%2B-c51a4a)](#instalação-no-raspberry-pi)

Painel de chamada de pacientes para Unidades Básicas de Saúde, integrado ao PEC
(e-SUS APS). O profissional chama o paciente por um botão dentro do atendimento,
e a TV da sala de espera mostra o nome, a sala e o caminho na planta da unidade, com aviso
sonoro e voz em português gerada no próprio aparelho, sem internet.

![Tela de chamada](docs/painel-chamada.png)

- Nome do paciente em destaque, legível a vários metros
- Sala com seta de direção e a sala acesa na planta da unidade
- Voz natural offline ([Piper](https://github.com/rhasspy/piper)), cerca de 1,5 s por chamada num Raspberry Pi 3
- Integrado ao PEC por extensão do Chrome: o botão no atendimento chama o paciente, com o nome social quando houver
- Últimas três chamadas na tela de espera
- Wi-Fi configurado pela própria TV, só com teclado
- Nenhum dado de paciente gravado em disco além de um áudio temporário

| Tela de espera | Últimas chamadas |
| --- | --- |
| ![Tela de espera](docs/painel-espera.png) | ![Últimas chamadas](docs/painel-ultimas.png) |

![Botão da extensão no atendimento do PEC](docs/extensao.png)

> Os nomes nas imagens são fictícios.

## Como funciona

```
 PEC (Chrome + extensão) ─ POST /api/chamar ─▶ servidor (Node.js) ─ SSE ─▶ painel na TV (Chromium)
                                                   │
                                                   └─ Piper TTS (Python) ─▶ WAV ─▶ painel
```

O servidor, o motor de voz e o painel rodam no mesmo Raspberry Pi ligado à
TV pelo HDMI. Os computadores dos consultórios só precisam da extensão e de
estar na mesma rede.

Quando uma chamada chega, a tela muda na hora e a voz é gerada em paralelo. A
frase é dividida em duas partes: "dirija-se ao consultório 1." é gerada uma vez
por sala e fica em cache; na chamada só o nome é sintetizado, e os dois áudios
são unidos.

## Requisitos

- Node.js 20 ou mais novo (o servidor não tem dependências)
- Python 3 com `piper-tts`, para a voz (sem ele o painel funciona sem voz)
- Google Chrome ou Chromium nos computadores que usam a extensão

## Rodar no computador

```bash
git clone https://github.com/shovelcheco2/chamada-pacientes.git
cd chamada-pacientes

python3 -m venv ~/piper-venv
~/piper-venv/bin/pip install piper-tts

mkdir -p ~/vozes
cd ~/vozes
curl -LO https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/cadu/medium/pt_BR-cadu-medium.onnx
curl -LO https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/cadu/medium/pt_BR-cadu-medium.onnx.json
cd -

node server.js
```

Abra `http://localhost:8000/previa`: o painel em 1280×720 ao lado de botões
para simular chamadas. O servidor procura o Python em `~/piper-venv/bin/python`
ou na variável `PIPER_PYTHON`.

| Endereço | O que é |
| --- | --- |
| `/painel` | Painel da TV (`?mudo=1` para não tocar som) |
| `/previa` | Painel com controles para simular chamadas |
| `/extensao` | Instruções e download da extensão do PEC |
| `/rede` | Wi-Fi do painel (só no próprio aparelho) |

## Instalação no Raspberry Pi

Testado num Raspberry Pi 3B com Raspberry Pi OS Lite 64-bit (Debian 13) e uma
TV em 1280×720. Os comandos supõem o usuário `pi`; troque nos arquivos de
`deploy/` se for outro.

1. Pacotes:

   ```bash
   sudo apt install nodejs chromium cage wlr-randr python3-venv
   ```

2. Copie o projeto para `~/chamada-pacientes` e instale a voz como em
   [Rodar no computador](#rodar-no-computador).

3. Serviço do servidor:

   ```bash
   sudo cp deploy/chamada.service /etc/systemd/system/
   sudo systemctl enable --now chamada
   ```

4. Painel em tela cheia: ative o login automático no console
   (`sudo raspi-config` › System Options › Boot / Auto Login › Console Autologin)
   e acrescente `deploy/bash_profile` ao `~/.bash_profile`. O `kiosk.sh` abre o
   Chromium em modo quiosque dentro do `cage` e esconde o cursor.

5. Som, navegador e Wi-Fi:

   ```bash
   sudo cp deploy/asound.conf /etc/asound.conf
   sudo mkdir -p /etc/chromium/policies/managed
   sudo cp deploy/chromium-politicas.json /etc/chromium/policies/managed/painel.json
   sudo cp deploy/wifi-powersave-off.conf /etc/NetworkManager/conf.d/
   ```

6. Reinicie. O rodapé da TV mostra o endereço do painel; reserve esse IP no
   roteador (DHCP) para ele não mudar.

Sem rede, aperte **W** no teclado ligado ao Pi para escolher o Wi-Fi.

### Atualizar

```bash
rsync -a --exclude .git --exclude cache --exclude fotos --exclude vozes ./ <usuario>@<ip-do-pi>:chamada-pacientes/
ssh <usuario>@<ip-do-pi> 'sudo systemctl restart chamada; sudo systemctl restart getty@tty1'
```

## Configuração

Tudo fica em `config.json`, que é recarregado ao salvar. O arquivo do
repositório é um exemplo: troque o nome da unidade, as salas, a planta e o
endereço do PEC pelos do seu local.

| Campo | Descrição |
| --- | --- |
| `posto` | Nome das unidades no topo do painel; separe com ` · ` |
| `logo` | Imagem no topo do painel, relativa a `public/` (ex.: `img/logo.png`); sem ela o painel mostra só o nome |
| `pec` | Endereço do PEC do município, ou uma lista quando ele também é aberto pelo IP (`["https://pec.exemplo.gov.br", "http://203.0.113.10"]`); o `.zip` da extensão baixado do painel já sai com eles |
| `porta` | Porta HTTP (padrão 8000) |
| `voz.modelo` | Caminho do modelo Piper (`~` e caminhos relativos ao projeto são aceitos) |
| `voz.velocidade` | `length_scale` do Piper: acima de 1 fala mais devagar |
| `painel.segundos_na_tela` | Tempo da chamada na tela quando não há fila |
| `painel.limpar_as` | Horários em que a lista de chamadas é apagada (padrão `["12:30", "00:00"]`) |
| `planta` | `{ "arquivo": "plantas/<arquivo>.svg", "provisoria": false }` |
| `pronuncias` | Correções de pronúncia por palavra, ex.: `{ "Espindola": "Espíndola" }` |
| `fala.modelo` | Frase falada (padrão `{nome}, dirija-se {destino}.`) |
| `salas[]` | `id`, `nome`, `destino_falado`, `cor`, `simbolo`, `seta` (`direita`, `esquerda`, `frente`, `baixo`) e `foto_porta` (arquivo em `fotos/`) |

### Logo

Coloque a imagem da sua unidade ou prefeitura em `public/img/` (PNG com fundo
transparente, de preferência) e aponte para ela em `config.json`:

```json
"logo": "img/logo.png"
```

O logo aparece numa placa branca no topo da tela de espera e, menor, no canto
da tela de chamada. Sem `logo`, o painel mostra só o nome da unidade.

### Planta da unidade

Um SVG em `public/plantas/`, sem cores (o painel pinta pelo CSS). Use
`public/plantas/planta-exemplo.svg` como ponto de partida:

- sala chamável: `class="comodo" data-sala="<id da sala>"`
- outros cômodos: `class="comodo"`; recepção e corredores: `class="comodo espera"`
- paredes soltas: `class="parede"`
- rótulos: `<text class="rotulo" x=".." y="..">`, com x/y no centro do texto
- lugar da TV: um grupo com `id="voce-esta-aqui"` contendo `circle.voce-onda` e `circle.voce-ponto`

Se a sala chamada não estiver na planta, a tela de chamada aparece sem ela.

## Extensão do PEC

A extensão (`extensao/`, Manifest V3) põe o botão **Chamar no painel** no
cabeçalho do atendimento e da escuta inicial do PEC, ao lado do botão SUS
Digital, com a mesma altura, fonte e cor dele. O nome do cidadão (o nome social, se houver) e o do
profissional vêm da API GraphQL do próprio PEC, com a sessão de quem está
logado. Nada é guardado: o nome vai direto para o painel.

Para instalar num computador, abra `http://<ip-do-painel>:8000/extensao`. O
`.zip` baixado já vem com o endereço do painel e o do PEC (campo `pec` do
`config.json`); carregue-o em
`chrome://extensions` com o modo do desenvolvedor ligado e escolha a sala do
computador.

Para instalar a partir da pasta `extensao/` sem passar pelo painel, troque
`https://pec.exemplo.gov.br` pelo endereço do seu PEC em `host_permissions` e
`content_scripts.matches` no `extensao/manifest.json`.

Na tela de configuração, **Salvar** guarda só o endereço do painel (útil quando
o IP do Raspberry Pi muda) e **Buscar salas** lista as salas para escolher a
deste computador.

## API

| Método | Rota | Corpo / parâmetros |
| --- | --- | --- |
| `POST` | `/api/chamar` | `{ "sala_id", "nome", "profissional"?, "pronuncia"? }` |
| `GET` | `/api/eventos` | SSE com as chamadas, para o painel |
| `GET` | `/api/config` | Salas e dados públicos |

Os `POST` exigem `Content-Type: application/json`.

## Privacidade

- O histórico de chamadas fica só na memória do servidor, por no máximo 8 horas, e é apagado nos horários de `painel.limpar_as`.
- Os áudios com nomes de pacientes ficam em `cache/nomes` e são apagados depois de 1 hora.
- O log do servidor registra a sala, nunca o nome.
- A troca de Wi-Fi só é aceita do próprio aparelho, e a senha não passa pela linha de comando.

## Segurança

O sistema foi pensado para a rede interna da unidade e não tem login: qualquer
computador na mesma rede pode enviar uma chamada para a API.
Use uma rede sem acesso de visitantes. A tela de Wi-Fi usa `sudo` sem senha
para o `nmcli`; restrinja o usuário do painel no `sudoers` se o Pi tiver outros
usos.

## Créditos

Desenvolvido com auxílio de ferramentas de IA.

Voz [Piper](https://github.com/rhasspy/piper) com o modelo `pt_BR-cadu-medium`.
Fonte [Atkinson Hyperlegible Next](https://www.brailleinstitute.org/freefont/),
do Braille Institute, sob a [SIL Open Font License](public/fontes/OFL.txt).

## Licença

[MIT](LICENSE)
