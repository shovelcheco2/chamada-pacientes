'use strict';

const RE_ATENDIMENTO = /\/lista-atendimento\/atendimento\/(\d+)(\/|$)/;
const PAUSA_APOS_CHAMAR_MS = 4000;

let raiz = null;
let botao = null;
let aviso = null;
let atendimentoAtual = null;
let config = { sala: null };

async function gql(query, variables) {
  const r = await fetch('/api/graphql', {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors) throw new Error('O PEC não devolveu os dados do atendimento. A sessão expirou?');
  return j.data;
}

async function dadosDaChamada(idAtendimento) {
  const d = await gql(`query ($id: ID!) {
      atendimento(id: $id) { cidadao { nome nomeSocial } }
      sessao { profissional { nome } }
    }`, { id: idAtendimento });
  const c = d && d.atendimento && d.atendimento.cidadao;
  if (!c) throw new Error('Não achei o cidadão deste atendimento.');
  const nome = (c.nomeSocial && c.nomeSocial.trim()) || c.nome;
  const prof = d.sessao && d.sessao.profissional && d.sessao.profissional.nome;
  return { nome: formatarNome(nome), profissional: prof ? formatarNome(prof) : null };
}

const MINUSCULAS = new Set(['da', 'das', 'de', 'do', 'dos', 'e']);
function formatarNome(t) {
  t = String(t || '').trim().replace(/\s+/g, ' ');
  if (t !== t.toUpperCase()) return t;
  return t.toLowerCase().split(' ').map((p, i) =>
    i > 0 && MINUSCULAS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

function criar() {
  raiz = document.createElement('div');
  raiz.id = 'cnp-raiz';
  raiz.innerHTML = `
    <div id="cnp-aviso" role="status" aria-live="polite"></div>
    <button type="button" id="cnp-botao">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5Z" fill="currentColor"/>
        <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <span id="cnp-texto"></span>
    </button>`;
  document.body.appendChild(raiz);
  botao = raiz.querySelector('#cnp-botao');
  aviso = raiz.querySelector('#cnp-aviso');
  botao.addEventListener('click', aoClicar);
  atualizarTexto();
}

function atualizarTexto(estado) {
  if (!botao) return;
  const texto = raiz.querySelector('#cnp-texto');
  botao.dataset.estado = estado || '';
  if (!config.sala) { texto.textContent = 'Configurar chamada no painel'; return; }
  texto.innerHTML = estado === 'chamando' ? 'Chamando…'
    : estado === 'ok' ? 'Chamado no painel ✓'
    : `Chamar no painel <small>${escapar(config.sala.nome)}</small>`;
}

function mostrarAviso(tipo, texto) {
  aviso.className = tipo || '';
  aviso.textContent = texto || '';
}

async function aoClicar() {
  if (!config.sala) { chrome.runtime.sendMessage({ tipo: 'opcoes' }); return; }
  if (botao.disabled) return;
  botao.disabled = true;
  atualizarTexto('chamando');
  mostrarAviso('', '');
  try {
    const dados = await dadosDaChamada(atendimentoAtual);
    const r = await chrome.runtime.sendMessage({ tipo: 'chamar', ...dados });
    if (!r || !r.ok) throw new Error((r && r.erro) || 'Falha ao chamar.');
    atualizarTexto('ok');
    if (!r.paineis) mostrarAviso('alerta', 'Chamada enviada, mas o painel da TV parece desligado.');
    else if (!r.voz) mostrarAviso('alerta', 'Chamada na tela, mas a voz está desligada no painel.');
    setTimeout(() => { botao.disabled = false; atualizarTexto(); }, PAUSA_APOS_CHAMAR_MS);
  } catch (e) {
    mostrarAviso('erro', e.message || String(e));
    botao.disabled = false;
    atualizarTexto();
  }
}

function remover() {
  if (raiz) raiz.remove();
  raiz = botao = aviso = null;
}

function verificar() {
  const m = RE_ATENDIMENTO.exec(location.pathname);
  const id = m ? m[1] : null;
  if (id !== atendimentoAtual) {
    atendimentoAtual = id;
    if (raiz) { mostrarAviso('', ''); botao.disabled = false; atualizarTexto(); }
  }
  if (id && !raiz) criar();
  if (!id && raiz) remover();
}

function escapar(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

chrome.storage.local.get(['sala']).then(c => { config.sala = c.sala || null; atualizarTexto(); });
chrome.storage.onChanged.addListener(mud => {
  if (mud.sala) { config.sala = mud.sala.newValue || null; atualizarTexto(); }
});

setInterval(verificar, 600);
verificar();
