import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient, ApiError, testConnection } from '../src/api';
import { LOCAL_SERVER_URL } from '../src/domain';
import { createLocalServer, memoryStore } from '../src/local/server';
import { SAMPLE_ACCOUNTS, SAMPLE_PASSWORD } from '../src/local/seed';
import type { Bootstrap, LoginResult, Message } from '../src/types';

const NOW = new Date(2026, 11, 9, 10, 0, 0);
function setup(store = memoryStore()) {
  const server = createLocalServer(store, { now: () => new Date(NOW) });
  const client = (token: string | null = null) => new ApiClient(LOCAL_SERVER_URL, token, server.fetch);
  const login = async (email: string, senha = SAMPLE_PASSWORD) => {
    const result = await client().request<LoginResult>('login', { email, senha, codigo: '' });
    return client(result.token as string);
  };
  return { server, store, client, login };
}
const future = (days: number, hour: number) => { const d = new Date(NOW); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0);
  const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:00`; };

test('local database answers ping/health like the PHP API, so "Testar conexão" passes', async () => {
  const { server } = setup();
  const report = await testConnection(LOCAL_SERVER_URL, server.fetch);
  assert.equal(report.ok, true, report.summary);
});

test('every sample account logs in with its role; wrong passwords and missing tokens are refused', async () => {
  const { client, login } = setup();
  const roles = { 'admin@condo.com': 'admin', 'sindico@condo.com': 'sindico', 'morador@condo.com': 'morador', 'prestador@condo.com': 'prestador' };
  assert.equal(SAMPLE_ACCOUNTS.length, 4);
  for (const { email } of SAMPLE_ACCOUNTS) {
    const data = await (await login(email)).request<Bootstrap>('bootstrap');
    assert.equal(data.user.tipo_usuario, roles[email as keyof typeof roles], email);
    assert.equal(data.access?.role, data.user.tipo_usuario);
  }
  await assert.rejects(client().request('login', { email: 'morador@condo.com', senha: 'errada123', codigo: '' }), (e: ApiError) => e.status === 401 && /inválidos/.test(e.message));
  await assert.rejects(client().request('bootstrap'), (e: ApiError) => e.status === 401);
  await assert.rejects(client('a'.repeat(64)).request('bootstrap'), (e: ApiError) => e.status === 401 && /expirou/.test(e.message));
});

test('each role sees its own data and management is limited to the approved syndic and the admin', async () => {
  const { login } = setup();
  const resident = await (await login('morador@condo.com')).request<Bootstrap>('bootstrap');
  assert.ok(resident.tickets.length > 0 && resident.tickets.every(t => Number(t.usuario_id) === Number(resident.user.id)));
  assert.equal(resident.access?.manager, false);
  assert.ok(resident.notices.every(n => n.status === 'publicado'), 'residents only see published notices');
  assert.ok(resident.areas.length > 0 && resident.reservations.length > 0 && resident.chats.length > 0 && resident.community?.nome);
  const syndic = await (await login('sindico@condo.com')).request<Bootstrap>('bootstrap');
  assert.equal(syndic.access?.manager, true);
  assert.ok(syndic.notices.some(n => n.status === 'rascunho'), 'manager also sees drafts');
  assert.ok(syndic.tickets.length > resident.tickets.length);
  const provider = await (await login('prestador@condo.com')).request<Bootstrap>('bootstrap');
  assert.ok(provider.tickets.every(t => Number(t.prestador_id) === Number(provider.user.id) || (t.status === 'aberto' && !t.prestador_id)));
  const admin = await (await login('admin@condo.com')).request<Bootstrap>('bootstrap');
  assert.equal(admin.access?.manager, true);
  assert.equal(admin.access?.condominios.length, 2);
  assert.equal(admin.access?.pending_verifications, 1);
  const pending = await (await login('paula@condo.com')).request<Bootstrap>('bootstrap');
  assert.equal(pending.access?.manager, false, 'syndic waiting for approval cannot manage');
});

test('ticket flow: resident opens, provider accepts and chats, resident cannot conclude, provider concludes', async () => {
  const { login } = setup();
  const resident = await login('morador@condo.com'), provider = await login('prestador@condo.com'), syndic = await login('sindico@condo.com');
  const { ticket } = await resident.request<{ ticket: { id: number; status: string } }>('create_ticket', {
    titulo: 'Tomada sem energia', descricao: 'A tomada da cozinha parou.', local_problema: 'Bloco A, 101', categoria: 'Elétrica', prioridade: 'Alta', data_servico: '2026-12-12' });
  assert.equal(ticket.status, 'aberto');
  assert.ok((await syndic.request<Bootstrap>('bootstrap')).notifications.some(n => n.chamado_id === ticket.id), 'syndic is notified');
  await assert.rejects(provider.request('create_ticket', { titulo: 'x', descricao: 'x', local_problema: 'x', categoria: 'Elétrica', prioridade: 'Alta', data_servico: '2026-12-12' }), (e: ApiError) => e.status === 403);
  const { chat_id } = await provider.request<{ chat_id: number }>('accept_ticket', { id: ticket.id });
  await assert.rejects(provider.request('accept_ticket', { id: ticket.id }), (e: ApiError) => e.status === 409);
  await provider.request('send_message', { chat_id, mensagem: 'Chego às 14h.' });
  const before = await resident.request<Bootstrap>('bootstrap');
  assert.equal(before.chats.find(c => Number(c.id) === chat_id)?.nao_lidas, 1);
  const { messages } = await resident.request<{ messages: Message[] }>('messages', undefined, { chat_id: String(chat_id) });
  assert.equal(messages.at(-1)?.mensagem, 'Chego às 14h.');
  assert.equal((await resident.request<Bootstrap>('bootstrap')).chats.find(c => Number(c.id) === chat_id)?.nao_lidas, 0);
  await assert.rejects(resident.request('ticket_status', { id: ticket.id, status: 'concluido' }), (e: ApiError) => e.status === 403);
  await provider.request('ticket_status', { id: ticket.id, status: 'concluido' });
  const after = await resident.request<Bootstrap>('bootstrap');
  assert.equal(after.tickets.find(t => Number(t.id) === ticket.id)?.status, 'concluido');
  assert.ok(after.notifications.some(n => n.titulo === 'Chamado concluído'));
  const joined = await syndic.request<{ chat_id: number }>('join_ticket_chat', { id: ticket.id });
  assert.equal(joined.chat_id, chat_id);
});

test('reservations reject overlaps and past periods; owner cancels; providers cannot reserve', async () => {
  const { login } = setup();
  const resident = await login('morador@condo.com'), other = await login('joao@condo.com');
  const booking = { area_id: 3, inicio: future(2, 9), fim: future(2, 11), observacao: 'Futebol' };
  const { id } = await resident.request<{ id: number }>('reserve', booking);
  await assert.rejects(other.request('reserve', { ...booking, inicio: future(2, 10), fim: future(2, 12) }), (e: ApiError) => e.status === 409);
  await other.request('reserve', { ...booking, inicio: future(2, 11), fim: future(2, 12) });
  await assert.rejects(resident.request('reserve', { ...booking, inicio: future(-1, 9), fim: future(-1, 10) }), (e: ApiError) => e.status === 400);
  await assert.rejects(other.request('cancel_reservation', { id }), (e: ApiError) => e.status === 403);
  await resident.request('cancel_reservation', { id });
  await assert.rejects((await login('prestador@condo.com')).request('reserve', booking), (e: ApiError) => e.status === 403);
});

test('syndic publishes a notice, residents read it; admin approves the pending syndic', async () => {
  const { login } = setup();
  const syndic = await login('sindico@condo.com'), resident = await login('morador@condo.com');
  await assert.rejects(resident.request('save_notice', { id: 0, titulo: 'x', conteudo: 'x', status: 'publicado', condominio_id: 0 }), (e: ApiError) => e.status === 403);
  const { id } = await syndic.request<{ id: number }>('save_notice', { id: 0, titulo: 'Dedetização', conteudo: 'Sábado, às 9h.', status: 'publicado', condominio_id: 0 });
  let data = await resident.request<Bootstrap>('bootstrap');
  assert.equal(data.notices.find(n => Number(n.id) === id)?.lido_em, null);
  await resident.request('read_notice', { id });
  data = await resident.request<Bootstrap>('bootstrap');
  assert.ok(data.notices.find(n => Number(n.id) === id)?.lido_em);
  const admin = await login('admin@condo.com');
  const overview = await admin.request<{ pending: { id: number }[]; totals: Record<string, number> }>('admin_overview');
  assert.equal(overview.pending.length, 1);
  assert.ok(overview.totals.total_usuarios >= 8);
  await assert.rejects(resident.request('admin_overview'), (e: ApiError) => e.status === 403);
  await admin.request('verify_syndic', { user_id: overview.pending[0].id, status: 'aprovado' });
  assert.equal((await (await login('paula@condo.com')).request<Bootstrap>('bootstrap')).access?.manager, true);
  const users = await admin.request<{ users: unknown[] }>('admin_users', undefined, { q: 'condo.com' });
  assert.ok(users.users.length >= 8);
});

test('registration creates a working account in an existing condominium and rejects duplicates', async () => {
  const { client } = setup();
  const form = { nome: 'Beatriz Nunes', email: 'bia@exemplo.com', cpf: '12345678901', telefone: '11955554444', senha: 'segura123', confirmar_senha: 'segura123', tipo_usuario: 'morador', condominio: 'residencial jardim das flores', unidade: 'Bloco C · 12' };
  const created = await client().request<LoginResult>('register', form);
  const data = await client(created.token as string).request<Bootstrap>('bootstrap');
  assert.equal(data.user.condominio, 'Residencial Jardim das Flores');
  await assert.rejects(client().request('register', form), (e: ApiError) => e.status === 409);
  await assert.rejects(client().request('register', { ...form, email: 'x@exemplo.com', telefone: '11900000000', condominio: 'Inexistente' }), (e: ApiError) => e.status === 400);
  await assert.rejects(client().request('register', { ...form, tipo_usuario: 'sindico' }), (e: ApiError) => e.status === 400);
});

test('data survives an app restart (new server on the same store) and reset restores the sample data', async () => {
  const store = memoryStore();
  const first = setup(store), resident = await first.login('morador@condo.com');
  await resident.request('create_ticket', { titulo: 'Persistência', descricao: 'Teste', local_problema: 'Casa', categoria: 'Limpeza', prioridade: 'Baixa', data_servico: '2026-12-15' });
  const restarted = setup(store);
  const again = await (await restarted.login('morador@condo.com')).request<Bootstrap>('bootstrap');
  assert.ok(again.tickets.some(t => t.titulo === 'Persistência'), 'ticket persisted');
  await restarted.server.reset();
  const fresh = await (await restarted.login('morador@condo.com')).request<Bootstrap>('bootstrap');
  assert.ok(!fresh.tickets.some(t => t.titulo === 'Persistência'));
  const saved = store.saved();
  assert.ok(saved && saved.users.every(u => !('senha' in u) && /^[a-f0-9]{64}$/.test(u.senha_hash)), 'only password hashes are stored');
});

test('method rules match the PHP API', async () => {
  const { client, login } = setup();
  await assert.rejects(client().request('ping', {}), (e: ApiError) => e.status === 405);
  const resident = await login('morador@condo.com');
  await assert.rejects(resident.request('create_ticket'), (e: ApiError) => e.status === 405);
  await assert.rejects(resident.request('nao_existe', {}), (e: ApiError) => e.status === 404);
});
