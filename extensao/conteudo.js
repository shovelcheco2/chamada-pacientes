// O botão entra no cabeçalho do atendimento e da escuta inicial, antes do botão "SUS Digital" do PEC.
// Os dados vêm da API do PEC, com a sessão de quem está logado. Nada é guardado.
'use strict';

const RE_ATENDIMENTO = /^\/lista-atendimento\/(?:atendimento|escuta-inicial)\/(\d+)(\/|$)/;
const RE_ANCORA = /sus\s*digital/i;
const PAUSA_APOS_CHAMAR_MS = 4000;
const AVISO_SOME_MS = 10000;

let raiz = null;
let botao = null;
let aviso = null;
let ancora = null;
let atendimentoAtual = null;
let chamando = false;
let timerAviso = null;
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
  raiz = document.createElement('span');
  raiz.id = 'cnp-raiz';
  raiz.innerHTML = `
    <button type="button" id="cnp-botao">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5 6 9H2v6h4l5 4V5Z" fill="currentColor"/>
        <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <span id="cnp-texto"></span>
    </button>
    <span id="cnp-aviso" role="status" aria-live="polite"></span>`;
  botao = raiz.querySelector('#cnp-botao');
  aviso = raiz.querySelector('#cnp-aviso');
  botao.addEventListener('click', aoClicar);
  atualizarTexto();
}

function casarEstilo() {
  if (!ancora || !botao) return;
  const s = getComputedStyle(ancora);
  const cor = s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)' ? s.backgroundColor : s.color;
  botao.style.setProperty('--cnp-cor', cor);
  botao.style.height = s.height;
  botao.style.borderRadius = s.borderRadius;
  botao.style.fontFamily = s.fontFamily;
  botao.style.fontSize = s.fontSize;
  botao.style.fontWeight = s.fontWeight;
  botao.style.paddingLeft = botao.style.paddingRight = s.paddingLeft;
  const pai = getComputedStyle(ancora.parentElement);
  const temGap = /flex|grid/.test(pai.display) && parseFloat(pai.columnGap) > 0;
  raiz.style.marginRight = temGap ? '0' : '8px';
}

function atualizarTexto(estado) {
  if (!botao) return;
  const texto = raiz.querySelector('#cnp-texto');
  botao.dataset.estado = estado || '';
  botao.disabled = chamando;
  if (!config.sala) {
    texto.textContent = 'Configurar chamada';
    botao.title = 'Escolher a sala deste computador para chamar no painel';
    return;
  }
  botao.title = `Chamar o paciente deste atendimento no painel (${config.sala.nome})`;
  texto.innerHTML = estado === 'chamando' ? 'Chamando…'
    : estado === 'ok' ? 'Chamado ✓'
    : `Chamar no painel <small>${escapar(config.sala.nome)}</small>`;
}

function mostrarAviso(tipo, texto) {
  if (!aviso) return;
  aviso.className = tipo || '';
  aviso.textContent = texto || '';
  clearTimeout(timerAviso);
  if (texto) timerAviso = setTimeout(() => mostrarAviso('', ''), AVISO_SOME_MS);
}

async function aoClicar() {
  if (!config.sala) { chrome.runtime.sendMessage({ tipo: 'opcoes' }); return; }
  if (chamando || !atendimentoAtual) return;
  chamando = true;
  atualizarTexto('chamando');
  mostrarAviso('', '');
  try {
    const dados = await dadosDaChamada(atendimentoAtual);
    const r = await chrome.runtime.sendMessage({ tipo: 'chamar', ...dados });
    if (!r || !r.ok) throw new Error((r && r.erro) || 'Falha ao chamar.');
    atualizarTexto('ok');
    if (!r.paineis) mostrarAviso('alerta', 'Chamada enviada, mas o painel da TV parece desligado.');
    else if (!r.voz) mostrarAviso('alerta', 'Chamada na tela, mas a voz está desligada no painel.');
    setTimeout(() => { chamando = false; atualizarTexto(); }, PAUSA_APOS_CHAMAR_MS);
  } catch (e) {
    mostrarAviso('erro', e.message || String(e));
    chamando = false;
    atualizarTexto();
  }
}

function acharAncora() {
  if (ancora && ancora.isConnected) return ancora;
  ancora = null;
  for (const el of document.querySelectorAll('button, a, [role="button"]')) {
    if (raiz && raiz.contains(el)) continue;
    if (RE_ANCORA.test(el.textContent || '') || RE_ANCORA.test(el.getAttribute('aria-label') || '')) return (ancora = el);
  }
  return null;
}

function remover() {
  if (raiz) raiz.remove();
}

function verificar() {
  const m = RE_ATENDIMENTO.exec(location.pathname);
  const id = m ? m[1] : null;
  if (id !== atendimentoAtual) {
    atendimentoAtual = id;
    mostrarAviso('', '');
  }
  const a = id && acharAncora();
  if (!a) { remover(); return; }
  if (!raiz) criar();
  if (raiz.nextElementSibling !== a || !raiz.isConnected) {
    a.parentElement.insertBefore(raiz, a);
    casarEstilo();
  }
}

function escapar(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

chrome.storage.local.get(['sala']).then(c => { config.sala = c.sala || null; atualizarTexto(); });
chrome.storage.onChanged.addListener(mud => {
  if (mud.sala) { config.sala = mud.sala.newValue || null; atualizarTexto(); }
});

// O PEC troca de tela sem recarregar a página.
let pendente = false;
function agendar() {
  if (pendente) return;
  pendente = true;
  requestAnimationFrame(() => { pendente = false; verificar(); });
}
new MutationObserver(agendar).observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('popstate', agendar);
setInterval(verificar, 1000);
verificar();
