// A página do PEC é HTTPS e o painel é HTTP na rede local: só a extensão consegue falar com o painel.
'use strict';

const TEMPO_LIMITE_MS = 8000;

function normalizarServidor(s) {
  s = String(s || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  const u = new URL(s);
  if (!u.port && u.protocol === 'http:') u.port = '8000';
  return u.origin;
}

async function pedir(url, opcoes = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TEMPO_LIMITE_MS);
  try {
    const r = await fetch(url, { ...opcoes, signal: ctrl.signal });
    let dados = {};
    try { dados = await r.json(); } catch {}
    if (!r.ok) throw new Error(dados.erro || `O painel respondeu com erro ${r.status}.`);
    return dados;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('O painel não respondeu a tempo. Ele está ligado e na mesma rede?');
    if (e instanceof TypeError) throw new Error('Não consegui falar com o painel. Confira o endereço e se ele está ligado.');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

async function chamar({ nome, profissional }) {
  const { servidor, sala } = await chrome.storage.local.get(['servidor', 'sala']);
  if (!servidor || !sala) throw new Error('Extensão sem configuração: clique no ícone da extensão e escolha a sala deste computador.');
  const r = await pedir(servidor + '/api/chamar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sala_id: sala.id, nome, profissional }),
  });
  return { ...r, sala: sala.nome };
}

async function salas(servidorDigitado) {
  const servidor = normalizarServidor(servidorDigitado);
  const c = await pedir(servidor + '/api/config');
  return { servidor, posto: c.posto, salas: (c.salas || []).map(s => ({ id: s.id, nome: s.nome })) };
}

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  const tarefas = {
    chamar: () => chamar(msg),
    salas: () => salas(msg.servidor),
    normalizar: async () => ({ servidor: normalizarServidor(msg.servidor) }),
    opcoes: async () => { await chrome.runtime.openOptionsPage(); return {}; },
  };
  const tarefa = tarefas[msg && msg.tipo];
  if (!tarefa) return false;
  tarefa().then(
    dados => responder({ ok: true, ...dados }),
    erro => responder({ ok: false, erro: erro.message || String(erro) }),
  );
  return true;
});

// Numa aba, não num popup: o pedido de permissão fecharia o popup.
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
