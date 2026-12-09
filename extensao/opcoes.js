'use strict';
const $ = id => document.getElementById(id);
const PADRAO = '';

function msg(tipo, texto) { $('msg').className = tipo; $('msg').textContent = texto; }
function escapar(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

async function mostrarAtual() {
  const { servidor, sala } = await chrome.storage.local.get(['servidor', 'sala']);
  $('servidor').value = servidor ? servidor.replace(/^http:\/\//, '') : PADRAO;
  $('atual').innerHTML = servidor && sala
    ? `Este computador chama para <strong>${escapar(sala.nome)}</strong><br><small>Painel: ${escapar(servidor)}</small>`
    : 'Ainda não configurado.';
  return { servidor, sala };
}

async function buscarSalas(evento) {
  if (evento) evento.preventDefault();
  $('buscar').disabled = true;
  msg('', '');
  try {
    const { servidor } = await chrome.runtime.sendMessage({ tipo: 'normalizar', servidor: $('servidor').value || PADRAO });
    if (!servidor) throw new Error('Digite o endereço que aparece no rodapé da TV.');
    const ok = await chrome.permissions.request({ origins: [servidor + '/*'] });
    if (!ok) throw new Error('Sem a permissão, a extensão não consegue falar com o painel.');
    const r = await chrome.runtime.sendMessage({ tipo: 'salas', servidor });
    if (!r.ok) throw new Error(r.erro);
    const { sala } = await chrome.storage.local.get('sala');
    $('salas').innerHTML = r.salas.map(s => `
      <label class="sala"><input type="radio" name="sala" value="${escapar(s.id)}"${sala && sala.id === s.id ? ' checked' : ''}>${escapar(s.nome)}</label>`).join('');
    $('salas').dataset.servidor = r.servidor;
    $('salas').salas = r.salas;
    $('passo-sala').classList.remove('oculto');
    if (sala && r.salas.some(s => s.id === sala.id)) {
      await chrome.storage.local.set({ servidor: r.servidor });
      await mostrarAtual();
      msg('ok', `Painel encontrado (${r.posto || r.servidor}). Endereço salvo.`);
    } else {
      msg('ok', `Painel encontrado (${r.posto || r.servidor}). Escolha a sala.`);
    }
  } catch (e) {
    msg('erro', e.message || String(e));
  } finally {
    $('buscar').disabled = false;
  }
}

$('salas').addEventListener('change', async e => {
  const s = $('salas').salas.find(x => x.id === e.target.value);
  if (!s) return;
  await chrome.storage.local.set({ servidor: $('salas').dataset.servidor, sala: { id: s.id, nome: s.nome } });
  await mostrarAtual();
  msg('ok', `Pronto. As chamadas deste computador vão para ${s.nome}.`);
});

async function salvar() {
  $('salvar').disabled = true;
  msg('', '');
  try {
    const { servidor } = await chrome.runtime.sendMessage({ tipo: 'normalizar', servidor: $('servidor').value || PADRAO });
    if (!servidor) throw new Error('Digite o endereço que aparece no rodapé da TV.');
    const ok = await chrome.permissions.request({ origins: [servidor + '/*'] });
    if (!ok) throw new Error('Sem a permissão, a extensão não consegue falar com o painel.');
    await chrome.storage.local.set({ servidor });
    await mostrarAtual();
    msg('ok', `Endereço salvo: ${servidor}`);
  } catch (e) {
    msg('erro', e.message || String(e));
  } finally {
    $('salvar').disabled = false;
  }
}

$('form-servidor').addEventListener('submit', buscarSalas);
$('salvar').addEventListener('click', salvar);

mostrarAtual().then(async ({ servidor }) => {
  if (servidor && await chrome.permissions.contains({ origins: [servidor + '/*'] })) buscarSalas();
});
