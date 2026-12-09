
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn, execFile } = require('child_process');
const zlib = require('zlib');

const RAIZ = __dirname;
const ARQ_CONFIG = path.join(RAIZ, 'config.json');
const PASTA_PUBLICA = path.join(RAIZ, 'public');
const PASTA_FOTOS = path.join(RAIZ, 'fotos');
const PASTA_EXTENSAO = path.join(RAIZ, 'extensao');
const PASTA_CACHE = path.join(RAIZ, 'cache');
const PASTA_FRASES = path.join(PASTA_CACHE, 'frases');
const PASTA_NOMES = path.join(PASTA_CACHE, 'nomes');
const PYTHON = process.env.PIPER_PYTHON || path.join(os.homedir(), 'piper-venv/bin/python');

const MAX_HISTORICO = 30;
const VIDA_HISTORICO_MS = 8 * 3600e3;
const VIDA_AUDIO_NOME_MS = 3600e3;

for (const p of [PASTA_FOTOS, PASTA_FRASES, PASTA_NOMES]) fs.mkdirSync(p, { recursive: true });

let config = lerConfig();

function lerConfig() {
  const c = JSON.parse(fs.readFileSync(ARQ_CONFIG, 'utf8'));
  c.porta = c.porta || 8000;
  c.painel = Object.assign({ segundos_na_tela: 15, limpar_as: ['12:30', '00:00'] }, c.painel);
  c.fala = Object.assign({ modelo: '{nome}, dirija-se {destino}.' }, c.fala);
  c.pronuncias = c.pronuncias || {};
  c.salas = c.salas || [];
  return c;
}

function configPublica() {
  return {
    posto: config.posto,
    logo: config.logo ? '/static/' + config.logo.replace(/^\/+/, '') : null,
    porta: config.porta,
    ips: meusIps(),
    painel: config.painel,
    planta: config.planta && config.planta.arquivo
      ? { arquivo: '/static/' + config.planta.arquivo.replace(/^\/+/, ''), provisoria: !!config.planta.provisoria }
      : null,
    salas: config.salas.map(s => ({
      id: s.id, nome: s.nome, cor: s.cor, simbolo: s.simbolo, seta: s.seta,
      foto_porta: s.foto_porta ? '/fotos/' + path.basename(s.foto_porta) : null,
    })),
  };
}

let recarregando = null;
fs.watch(RAIZ, (evento, arquivo) => {
  if (arquivo && arquivo !== path.basename(ARQ_CONFIG)) return;
  clearTimeout(recarregando);
  recarregando = setTimeout(() => {
    try {
      config = lerConfig();
      log('config.json recarregado');
      if (voz.pronto) prepararFrasesDasSalas();
      programarLimpeza();
      enviarParaTodos('config', configPublica());
    } catch (e) {
      log('ERRO ao ler config.json (mantendo a anterior): ' + e.message);
    }
  }, 500);
});

const voz = {
  processo: null,
  pronto: false,
  fila: new Map(),
  buffer: '',
};

function caminhoDoModelo() {
  const m = config.voz && config.voz.modelo;
  if (!m) return null;
  return path.resolve(RAIZ, m.replace(/^~(?=\/|$)/, os.homedir()));
}

function iniciarVoz() {
  const modelo = caminhoDoModelo();
  if (!modelo || !fs.existsSync(modelo) || !fs.existsSync(PYTHON)) {
    log('Voz desativada (modelo ou Python do Piper não encontrado). O painel funciona sem voz.');
    return;
  }
  const args = [path.join(RAIZ, 'tts/piper_worker.py'), modelo, String((config.voz && config.voz.velocidade) || 1)];
  const p = spawn(PYTHON, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  voz.processo = p;
  voz.buffer = '';
  p.stdout.on('data', d => {
    voz.buffer += d.toString('utf8');
    let i;
    while ((i = voz.buffer.indexOf('\n')) >= 0) {
      const linha = voz.buffer.slice(0, i);
      voz.buffer = voz.buffer.slice(i + 1);
      let msg;
      try { msg = JSON.parse(linha); } catch { continue; }
      if (msg.pronto) {
        voz.pronto = true;
        log('Voz pronta.');
        prepararFrasesDasSalas();
        enviarParaTodos('config', configPublica());
        continue;
      }
      const pend = voz.fila.get(msg.id);
      if (!pend) continue;
      voz.fila.delete(msg.id);
      msg.ok ? pend.resolve(msg) : pend.reject(new Error(msg.erro));
    }
  });
  p.on('exit', codigo => {
    log(`Motor de voz parou (código ${codigo}). Reiniciando em 3 s.`);
    voz.pronto = false;
    voz.processo = null;
    for (const pend of voz.fila.values()) pend.reject(new Error('motor de voz reiniciou'));
    voz.fila.clear();
    setTimeout(iniciarVoz, 3000);
  });
}

const geracoesEmAndamento = new Map();
function falar(texto, pasta) {
  if (!voz.pronto) return Promise.resolve(null);
  const hash = crypto.createHash('sha1').update(texto + '|' + JSON.stringify(config.voz)).digest('hex').slice(0, 16);
  const nome = hash + '.wav';
  const arquivo = path.join(pasta, nome);
  const publico = '/audio/' + path.basename(pasta) + '/' + nome;
  if (fs.existsSync(arquivo)) {
    const agora = new Date();
    fs.utimes(arquivo, agora, agora, () => {});
    return Promise.resolve(publico);
  }
  if (geracoesEmAndamento.has(arquivo)) return geracoesEmAndamento.get(arquivo);
  const id = crypto.randomUUID();
  const promessa = new Promise((resolve, reject) => {
    voz.fila.set(id, { resolve, reject });
    voz.processo.stdin.write(JSON.stringify({ id, texto, arquivo }) + '\n');
  })
    .then(r => { log(`voz gerada em ${r.segundos}s`); return publico; })
    .catch(e => { log('ERRO na voz: ' + e.message); return null; })
    .finally(() => geracoesEmAndamento.delete(arquivo));
  geracoesEmAndamento.set(arquivo, promessa);
  return promessa;
}

function semAcento(t) { return t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function textoDaFala(sala, nomeFalado) {
  const destino = sala.destino_falado || ('à ' + sala.nome);
  return config.fala.modelo.replace('{nome}', nomeFalado).replace('{destino}', destino);
}

function partesDaFala(sala, nomeFalado) {
  const m = /^\{nome\}\s*,\s*(.+)$/.exec(config.fala.modelo.trim());
  if (!m) return null;
  const destino = sala.destino_falado || ('à ' + sala.nome);
  return { nome: nomeFalado + ',', resto: m[1].replace('{destino}', destino) };
}

function juntarWavs(arquivos, destino, pausaMs) {
  const partes = arquivos.map(a => fs.readFileSync(a));
  const cab = partes[0].subarray(0, 44);
  const taxaBytes = cab.readUInt32LE(28);
  const alinhamento = cab.readUInt16LE(32);
  let silencio = Math.round(taxaBytes * pausaMs / 1000);
  silencio -= silencio % alinhamento;
  const dados = [];
  partes.forEach((b, i) => {
    if (i) dados.push(Buffer.alloc(silencio));
    dados.push(b.subarray(44));
  });
  const corpo = Buffer.concat(dados);
  const novo = Buffer.from(cab);
  novo.write('RIFF', 0); novo.writeUInt32LE(36 + corpo.length, 4);
  novo.write('data', 36); novo.writeUInt32LE(corpo.length, 40);
  const tmp = destino + '.tmp';
  fs.writeFileSync(tmp, Buffer.concat([novo, corpo]));
  fs.renameSync(tmp, destino);
}
function cabecalhoSimples(arquivo) {
  const b = Buffer.alloc(44);
  const fd = fs.openSync(arquivo, 'r');
  try { fs.readSync(fd, b, 0, 44, 0); } finally { fs.closeSync(fd); }
  return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 12, 16) === 'fmt ' && b.toString('ascii', 36, 40) === 'data';
}

async function falarChamada(sala, nomeFalado) {
  const partes = partesDaFala(sala, nomeFalado);
  if (!partes) return falar(textoDaFala(sala, nomeFalado), PASTA_NOMES);
  const [aNome, aResto] = await Promise.all([falar(partes.nome, PASTA_NOMES), falar(partes.resto, PASTA_FRASES)]);
  if (!aNome || !aResto) return falar(textoDaFala(sala, nomeFalado), PASTA_NOMES);
  const local = a => path.join(PASTA_CACHE, a.replace('/audio/', ''));
  try {
    if (!cabecalhoSimples(local(aNome)) || !cabecalhoSimples(local(aResto))) throw new Error('WAV fora do padrão');
    const nomeFinal = crypto.createHash('sha1').update(aNome + '|' + aResto).digest('hex').slice(0, 16) + '.wav';
    const final = path.join(PASTA_NOMES, nomeFinal);
    if (!fs.existsSync(final)) juntarWavs([local(aNome), local(aResto)], final, 120);
    return '/audio/' + path.basename(PASTA_NOMES) + '/' + nomeFinal;
  } catch (e) {
    log('não deu para juntar a fala (' + e.message + '); gerando inteira');
    return falar(textoDaFala(sala, nomeFalado), PASTA_NOMES);
  }
}

async function prepararFrasesDasSalas() {
  for (const sala of config.salas) {
    const partes = partesDaFala(sala, '');
    if (partes) await falar(partes.resto, PASTA_FRASES);
  }
}

function aplicarPronuncias(nome) {
  const tabela = new Map(Object.entries(config.pronuncias).map(([k, v]) => [semAcento(k), v]));
  return nome.split(/(\s+)/).map(p => tabela.get(semAcento(p)) || p).join('');
}

let historico = [];

const clientes = new Set();

function enviar(c, evento, dados) {
  c.res.write(`event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`);
}
function enviarParaTodos(evento, dados) { for (const c of clientes) enviar(c, evento, dados); }

function resumo(ch) {
  return { id: ch.id, sala_id: ch.sala_id, nome: ch.nome, profissional: ch.profissional, hora: ch.hora,
           audio_nome: ch.audio_nome, voz_pendente: ch.voz_pendente };
}

let relogioLimpeza = null;
function proximaLimpeza(agora = new Date()) {
  let melhor = null;
  for (const h of config.painel.limpar_as || []) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(h).trim());
    if (!m) continue;
    const d = new Date(agora); d.setHours(+m[1], +m[2], 0, 0);
    if (d <= agora) d.setDate(d.getDate() + 1);
    if (!melhor || d < melhor) melhor = d;
  }
  return melhor;
}
function programarLimpeza() {
  clearTimeout(relogioLimpeza);
  const quando = proximaLimpeza();
  if (!quando) return;
  relogioLimpeza = setTimeout(() => {
    historico = [];
    enviarParaTodos('limpar', {});
    log('Lista de chamadas limpa (horário programado).');
    programarLimpeza();
  }, quando - Date.now());
}

function limparHistorico() {
  const limite = Date.now() - VIDA_HISTORICO_MS;
  historico = historico.filter(c => c.criada > limite).slice(-MAX_HISTORICO);
}

async function chamar(dados) {
  const sala = config.salas.find(s => s.id === dados.sala_id);
  if (!sala) throw new ErroHttp(400, 'Sala desconhecida.');
  const nome = String(dados.nome || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!nome) throw new ErroHttp(400, 'Digite o nome do paciente.');
  const pronuncia = String(dados.pronuncia || '').trim().slice(0, 120) || null;
  const profissional = String(dados.profissional || '').trim().replace(/\s+/g, ' ').slice(0, 80) || null;

  const nomeFalado = pronuncia || aplicarPronuncias(nome);
  const ch = {
    id: crypto.randomUUID(), sala_id: sala.id, nome, profissional, pronuncia,
    hora: new Date().toISOString(), criada: Date.now(),
    audio_nome: null, voz_pendente: voz.pronto,
  };
  historico.push(ch);
  limparHistorico();
  enviarParaTodos('chamada', resumo(ch));
  log(`chamada: sala ${sala.id}`); // sem o nome no log (LGPD)

  if (voz.pronto) {
    falarChamada(sala, nomeFalado).then(audio => {
      ch.audio_nome = audio;
      ch.voz_pendente = false;
      enviarParaTodos('voz', { id: ch.id, audio_nome: audio });
    });
  }
  return { id: ch.id, paineis: clientes.size, voz: voz.pronto };
}

function historicoGeral() {
  return historico.slice(-3).reverse().map(c => ({ sala_id: c.sala_id, nome: c.nome, profissional: c.profissional, hora: c.hora }));
}

setInterval(() => {
  const limite = Date.now() - VIDA_AUDIO_NOME_MS;
  for (const f of fs.readdirSync(PASTA_NOMES)) {
    const p = path.join(PASTA_NOMES, f);
    try { if (fs.statSync(p).mtimeMs < limite) fs.unlinkSync(p); } catch {}
  }
  limparHistorico();
}, 10 * 60e3);

setInterval(() => { for (const c of clientes) c.res.write(': ping\n\n'); }, 20e3);


function ehLocal(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function meusIps() {
  const ips = [];
  for (const lista of Object.values(os.networkInterfaces()))
    for (const a of lista || []) if (a.family === 'IPv4' && !a.internal) ips.push(a.address);
  return ips;
}

function executar(cmd, args, tempo = 30000, entrada) {
  return new Promise(resolve => {
    const filho = execFile(cmd, args, { timeout: tempo, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) =>
      resolve({ ok: !err, saida: String(stdout || ''), erro: String(stderr || (err && err.message) || '') }));
    if (entrada !== undefined) filho.stdin.end(entrada);
  });
}

// A senha vai pela entrada padrão, nunca na linha de comando: o sudo registra a linha de comando no journal.
function perfilWifi(id, uuid, ssid, senha) {
  const valor = t => t.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/^ /, '\\s');
  const ssidSeguro = /^[\w .-]+$/.test(ssid) && !/^ | $/.test(ssid)
    ? ssid : Array.from(Buffer.from(ssid, 'utf8')).join(';') + ';';
  return ['[connection]', 'id=' + valor(id), 'uuid=' + uuid, 'type=wifi', 'autoconnect=true', '',
    '[wifi]', 'mode=infrastructure', 'ssid=' + ssidSeguro, '',
    ...(senha ? ['[wifi-security]', 'key-mgmt=wpa-psk', 'psk=' + valor(senha), ''] : []),
    '[ipv4]', 'method=auto', '', '[ipv6]', 'method=auto', ''].join('\n');
}

function camposNmcli(linha) {
  const campos = []; let atual = '';
  for (let i = 0; i < linha.length; i++) {
    if (linha[i] === '\\' && i + 1 < linha.length) { atual += linha[++i]; continue; }
    if (linha[i] === ':') { campos.push(atual); atual = ''; continue; }
    atual += linha[i];
  }
  campos.push(atual);
  return campos;
}

async function estadoRede(varrer) {
  if (varrer) {
    await executar('sudo', ['-n', 'nmcli', 'device', 'wifi', 'rescan']);
    await new Promise(r => setTimeout(r, 5000));
  }
  const r = await executar('nmcli', ['-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'no']);
  const porNome = new Map();
  let atual = null;
  for (const linha of r.saida.split('\n')) {
    if (!linha.trim()) continue;
    const [uso, ssid, sinal, seg] = camposNmcli(linha);
    if (!ssid) continue;
    const rede = { ssid, sinal: Number(sinal) || 0, segura: !!seg && seg !== '--', em_uso: uso === '*' };
    if (rede.em_uso) atual = rede;
    const ja = porNome.get(ssid);
    if (!ja || rede.em_uso || rede.sinal > ja.sinal) porNome.set(ssid, rede);
  }
  const redes = [...porNome.values()].sort((a, b) => (b.em_uso - a.em_uso) || (b.sinal - a.sinal));
  return { atual, ips: meusIps(), redes, erro: r.ok ? null : r.erro.trim() };
}

let conectando = false;
async function conectarWifi(ssid, senha) {
  if (conectando) throw new ErroHttp(409, 'Já estou conectando, aguarde.');
  ssid = String(ssid || '').slice(0, 64);
  senha = String(senha || '').slice(0, 64);
  if (!ssid) throw new ErroHttp(400, 'Escolha uma rede.');
  conectando = true;
  try {
    await executar('sudo', ['-n', 'nmcli', 'connection', 'delete', 'id', ssid]);
    const uuid = crypto.randomUUID();
    const arquivo = `/etc/NetworkManager/system-connections/painel-${uuid}.nmconnection`;
    const gravou = await executar('sudo', ['-n', 'sh', '-c', 'umask 077; cat > "$1"', 'sh', arquivo], 10000,
      perfilWifi(ssid, uuid, ssid, senha));
    if (!gravou.ok) throw new ErroHttp(500, 'Não consegui salvar a rede: ' + gravou.erro.trim());
    await executar('sudo', ['-n', 'nmcli', 'connection', 'load', arquivo]);
    const r = await executar('sudo', ['-n', 'nmcli', '--wait', '40', 'connection', 'up', 'uuid', uuid], 45000);
    if (!r.ok) {
      await executar('sudo', ['-n', 'nmcli', 'connection', 'delete', 'id', ssid]);
      const msg = /secrets|password|802-1x|psk/i.test(r.erro) ? 'Senha errada ou rede recusou a conexão.' :
                  /no network with ssid/i.test(r.erro) ? 'Rede não encontrada. Chegue mais perto ou atualize a lista.' :
                  'Não consegui conectar: ' + r.erro.trim().split('\n').pop();
      throw new ErroHttp(400, msg);
    }
    log('Wi-Fi conectado na rede escolhida no painel.');
    return { ok: true, ips: meusIps() };
  } finally {
    conectando = false;
  }
}

class ErroHttp extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

function enviarArquivo(res, arquivo, cache) {
  fs.stat(arquivo, (err, st) => {
    if (err || !st.isFile()) return responder(res, 404, { erro: 'Não encontrado.' });
    res.writeHead(200, {
      'Content-Type': TIPOS[path.extname(arquivo).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cache ? 'public, max-age=3600' : 'no-store',
    });
    fs.createReadStream(arquivo).pipe(res);
  });
}

function dentroDe(pasta, relativo) {
  const alvo = path.resolve(pasta, '.' + path.sep + decodeURIComponent(relativo));
  return alvo.startsWith(pasta + path.sep) ? alvo : null;
}

const TABELA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = TABELA_CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function montarZip(arquivos) {
  const locais = [], centrais = [];
  let deslocamento = 0;
  for (const { nome, dados } of arquivos) {
    const nomeBuf = Buffer.from(nome, 'utf8');
    const comprimido = zlib.deflateRawSync(dados);
    const crc = crc32(dados);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comprimido.length, 18); local.writeUInt32LE(dados.length, 22);
    local.writeUInt16LE(nomeBuf.length, 26); local.writeUInt16LE(0, 28);
    locais.push(local, nomeBuf, comprimido);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(comprimido.length, 20); central.writeUInt32LE(dados.length, 24);
    central.writeUInt16LE(nomeBuf.length, 28); central.writeUInt32LE(deslocamento, 42);
    centrais.push(central, nomeBuf);
    deslocamento += 30 + nomeBuf.length + comprimido.length;
  }
  const dirCentral = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(dirCentral.length, 12); fim.writeUInt32LE(deslocamento, 16);
  return Buffer.concat([...locais, dirCentral, fim]);
}
function listarArquivos(pasta, base = '') {
  return fs.readdirSync(pasta, { withFileTypes: true }).flatMap(e => {
    if (e.name.startsWith('.')) return [];
    const rel = base ? base + '/' + e.name : e.name;
    return e.isDirectory() ? listarArquivos(path.join(pasta, e.name), rel) : [rel];
  });
}
function manifestDoPec(texto, pec) {
  const origens = [].concat(pec).map(e => new URL(e).origin + '/*');
  const m = JSON.parse(texto);
  m.host_permissions = origens;
  m.content_scripts.forEach(c => { c.matches = origens; });
  return JSON.stringify(m, null, 2) + '\n';
}
function zipDaExtensao(enderecoPainel) {
  const arquivos = listarArquivos(PASTA_EXTENSAO).map(rel => {
    let dados = fs.readFileSync(path.join(PASTA_EXTENSAO, rel));
    if (rel === 'opcoes.js' && enderecoPainel)
      dados = Buffer.from(dados.toString('utf8').replace(/const PADRAO = '[^']*';/, `const PADRAO = '${enderecoPainel}';`));
    if (rel === 'manifest.json' && config.pec)
      dados = Buffer.from(manifestDoPec(dados.toString('utf8'), config.pec));
    return { nome: 'chamada-no-painel/' + rel, dados };
  });
  return montarZip(arquivos);
}
function enderecoDoPainel(req) {
  const host = String(req.headers.host || '');
  return /^[\w.\-]+(:\d+)?$/.test(host) ? host : `${meusIps()[0] || 'localhost'}:${config.porta}`;
}

function responder(res, status, obj) {
  const corpo = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(corpo);
}

// Só JSON: um site qualquer aberto num computador da rede não consegue mandar JSON para cá
// sem o preflight de CORS, que este servidor nunca autoriza.
function lerCorpo(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
      return reject(new ErroHttp(415, 'Envie os dados como JSON.'));
    let dados = '';
    req.on('data', d => {
      dados += d;
      if (dados.length > 10_000) { reject(new ErroHttp(413, 'Pedido grande demais.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(dados ? JSON.parse(dados) : {}); } catch { reject(new ErroHttp(400, 'JSON inválido.')); }
    });
    req.on('error', reject);
  });
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const rota = url.pathname;
  try {
    if (req.method === 'GET' && (rota === '/' || rota === '/index.html'))
      return enviarArquivo(res, path.join(PASTA_PUBLICA, 'index.html'));
    if (req.method === 'GET' && rota === '/painel')
      return enviarArquivo(res, path.join(PASTA_PUBLICA, 'painel.html'));
    if (req.method === 'GET' && rota === '/previa')
      return enviarArquivo(res, path.join(PASTA_PUBLICA, 'previa.html'));
    if (req.method === 'GET' && rota === '/extensao')
      return enviarArquivo(res, path.join(PASTA_PUBLICA, 'extensao.html'));
    if (req.method === 'GET' && rota === '/extensao.zip') {
      const zip = zipDaExtensao(enderecoDoPainel(req));
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length,
        'Content-Disposition': 'attachment; filename="chamada-no-painel.zip"', 'Cache-Control': 'no-store' });
      return res.end(zip);
    }
    if (req.method === 'GET' && rota === '/rede')
      return enviarArquivo(res, path.join(PASTA_PUBLICA, 'rede.html'));

    if (rota.startsWith('/api/rede')) {
      if (!ehLocal(req)) throw new ErroHttp(403, 'O Wi-Fi só pode ser trocado no próprio painel.');
      if (req.method === 'GET' && rota === '/api/rede')
        return responder(res, 200, await estadoRede(url.searchParams.get('varrer') === '1'));
      if (req.method === 'POST' && rota === '/api/rede/conectar') {
        const { ssid, senha } = await lerCorpo(req);
        return responder(res, 200, await conectarWifi(ssid, senha));
      }
    }

    if (req.method === 'GET' && rota === '/api/config') return responder(res, 200, configPublica());

    if (req.method === 'GET' && rota === '/api/eventos') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      });
      res.write('retry: 2000\n\n');
      const c = { res };
      clientes.add(c);
      enviar(c, 'ola', { config: configPublica(), historico: historicoGeral() });
      req.on('close', () => clientes.delete(c));
      return;
    }

    if (req.method === 'POST' && rota === '/api/chamar') {
      const r = await chamar(await lerCorpo(req));
      return responder(res, 200, r);
    }
    if (req.method === 'POST' && rota === '/api/log') {
      if (!ehLocal(req)) throw new ErroHttp(403, 'Só o painel.');
      const { msg } = await lerCorpo(req);
      log('painel: ' + String(msg).slice(0, 300));
      return responder(res, 200, { ok: true });
    }

    if (req.method === 'GET' && rota.startsWith('/audio/')) {
      const alvo = dentroDe(PASTA_CACHE, rota.slice('/audio/'.length));
      if (!alvo) throw new ErroHttp(404, 'Não encontrado.');
      return enviarArquivo(res, alvo, false);
    }
    if (req.method === 'GET' && rota.startsWith('/fotos/')) {
      const alvo = dentroDe(PASTA_FOTOS, rota.slice('/fotos/'.length));
      if (!alvo) throw new ErroHttp(404, 'Não encontrado.');
      return enviarArquivo(res, alvo, true);
    }
    if (req.method === 'GET' && rota.startsWith('/static/')) {
      const alvo = dentroDe(PASTA_PUBLICA, rota.slice('/static/'.length));
      if (!alvo) throw new ErroHttp(404, 'Não encontrado.');
      return enviarArquivo(res, alvo, false);
    }

    throw new ErroHttp(404, 'Página não encontrada.');
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) log('ERRO: ' + (e.stack || e.message));
    if (!res.headersSent) responder(res, status, { erro: e.message });
  }
});

function log(msg) {
  console.log(new Date().toLocaleTimeString('pt-BR') + ' ' + msg);
}

programarLimpeza();
servidor.listen(config.porta, '0.0.0.0', () => {
  log(`Servidor no ar na porta ${config.porta}. Painel: /painel`);
  iniciarVoz();
});
