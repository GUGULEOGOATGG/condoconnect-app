/**
 * Servidor local do CondoConnect: responde às mesmas operações de api/mobile.php, com as mesmas
 * regras de permissão, usando o banco SQLite do próprio aparelho. O app conversa com ele pelo
 * mesmo ApiClient usado com o servidor PHP, então todas as telas funcionam sem mudanças.
 */
import { categories, priorities } from '../domain';
import type { Role } from '../types';
import { createSeed, hashPassword, sqlDateTime, TABLES } from './seed';
import type { ChatRow, LocalState, TableName, TicketRow, UserRow } from './seed';
import { randomHex, sha256 } from './sha256';

export type LocalStore = { load(): Promise<LocalState | null>; save(state: LocalState): Promise<void>; clear(): Promise<void> };

/** Guarda o estado só na memória (testes). */
export function memoryStore(): LocalStore & { saved: () => LocalState | null } {
  let copy: string | null = null;
  return {
    async load() { return copy ? JSON.parse(copy) : null; },
    async save(state) { copy = JSON.stringify(state); },
    async clear() { copy = null; },
    saved: () => (copy ? JSON.parse(copy) : null),
  };
}

type Json = Record<string, unknown>;
class Reply { constructor(public status: number, public body: Json) {} }
const reply = (status: number, body: Json): never => { throw new Reply(status, body); };
const READ_ACTIONS = ['ping', 'health', 'bootstrap', 'messages', 'providers', 'admin_overview', 'admin_users'];
const SESSION_DAYS = 7;

function parseQuery(url: string): Record<string, string> {
  const query: Record<string, string> = {}, index = url.indexOf('?');
  if (index < 0) return query;
  for (const pair of url.slice(index + 1).split('&')) {
    if (!pair) continue;
    const [key, value = ''] = pair.split('=');
    try { query[decodeURIComponent(key.replace(/\+/g, ' '))] = decodeURIComponent(value.replace(/\+/g, ' ')); } catch { /* ignora parâmetro malformado */ }
  }
  return query;
}
const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
const int = (value: unknown) => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : 0; };
const clip = (value: string, size: number) => (value.length > size ? `${value.slice(0, size - 1)}…` : value);

export function createLocalServer(store: LocalStore, options: { now?: () => Date; latencyMs?: number } = {}) {
  const now = options.now ?? (() => new Date());
  let state: LocalState | null = null, loading: Promise<LocalState> | null = null, saving: Promise<void> = Promise.resolve();

  const ready = () => {
    if (state) return Promise.resolve(state);
    loading ??= (async () => {
      let loaded = await store.load();
      if (!loaded || loaded.version !== 1) { loaded = createSeed(now()); await store.save(loaded); }
      state = loaded;
      return loaded;
    })().finally(() => { loading = null; });
    return loading;
  };
  const persist = () => {
    const snapshot = state as LocalState;
    saving = saving.catch(() => {}).then(() => store.save(snapshot));
    return saving;
  };

  function handle(db: LocalState, method: string, action: string, query: Record<string, string>, data: Json, authorization: string): Json {
    const stamp = () => sqlDateTime(now());
    const next = (table: TableName) => (db.seq[table] = (db.seq[table] || 0) + 1);
    const userById = (id: number) => db.users.find(u => u.id === id);
    const condo = (id: number) => db.condominios.find(c => c.id === id);
    const mobileUser = (u: UserRow) => ({ id: u.id, nome: u.nome, email: u.email, telefone: u.telefone, tipo_usuario: u.tipo_usuario,
      condominio: condo(u.condominio_id)?.nome || '', unidade: u.unidade, email_verificado: u.email_verificado, verificado: u.verificado,
      avaliacao_media: u.avaliacao_media.toFixed(2), bio: u.bio || null, especialidades: u.especialidades || null, certificado_status: u.certificado_status });
    const issueToken = (u: UserRow) => {
      const token = randomHex(64), expires = new Date(now()); expires.setDate(expires.getDate() + SESSION_DAYS);
      db.sessions = db.sessions.filter(s => s.expira_em > stamp());
      db.sessions.push({ id: next('sessions'), user_id: u.id, token_hash: sha256(token), expira_em: sqlDateTime(expires) });
      return token;
    };
    const manages = (u: UserRow, condominioId: number) => condominioId > 0 && u.email_verificado === 1 && (u.tipo_usuario === 'admin'
      || (u.tipo_usuario === 'sindico' && u.verificado === 1 && u.certificado_status === 'aprovado' && u.condominio_id === condominioId));
    const notify = (userId: number, titulo: string, mensagem: string, extra: { chamado_id?: number; chat_id?: number; tipo?: string } = {}) => {
      db.notificacoes.push({ id: next('notificacoes'), user_id: userId, titulo, mensagem: clip(mensagem, 240), lida: 0, criado_em: stamp(),
        chamado_id: extra.chamado_id ?? null, chat_id: extra.chat_id ?? null, tipo: extra.tipo ?? 'geral' });
    };
    const syndicsOf = (condominioId: number) => db.users.filter(u => u.tipo_usuario === 'sindico' && u.status === 'ativo' && manages(u, condominioId));
    const history = (ticket: TicketRow, userId: number, status: string, observacao: string) =>
      db.historico.push({ id: next('historico'), chamado_id: ticket.id, usuario_id: userId, status_novo: status, observacao, criado_em: stamp() });

    if (!['GET', 'POST'].includes(method)) reply(405, { error: 'Método não permitido.' });
    if (!/^[a-z_]{1,40}$/.test(action)) reply(400, { error: 'Operação inválida.' });
    if ((method === 'GET') !== READ_ACTIONS.includes(action)) reply(405, { error: 'Método não permitido para esta operação.' });

    if (action === 'ping') return { app: 'CondoConnect', mobile_api: 1 };
    if (action === 'health') return { app: 'CondoConnect', mobile_api: 1, database: 'ok', tables: 'ok', missing_tables: [], schema_updated: true, ok: true };

    if (action === 'login') {
      const email = text(data.email).trim().toLowerCase(), senha = text(data.senha);
      if (!email || !senha || email.length > 190 || senha.length > 255) reply(400, { error: 'Informe e-mail e senha válidos.' });
      const u = db.users.find(row => row.email === email);
      if (!u || u.status !== 'ativo' || sha256(`${u.senha_sal}:${senha}`) !== u.senha_hash) reply(401, { error: 'E-mail ou senha inválidos.' });
      return { user: mobileUser(u as UserRow), token: issueToken(u as UserRow) };
    }
    if (action === 'register') {
      const tipo = text(data.tipo_usuario);
      if (!['morador', 'prestador'].includes(tipo)) reply(400, { error: 'Selecione morador ou prestador. O cadastro de síndicos está disponível no site.' });
      if (text(data.senha) !== text(data.confirmar_senha)) reply(400, { error: 'As senhas não conferem.' });
      const nome = text(data.nome).trim(), email = text(data.email).trim().toLowerCase(), cpf = text(data.cpf).replace(/\D/g, '');
      const telefone = text(data.telefone).replace(/\D/g, ''), senha = text(data.senha), unidade = text(data.unidade).trim();
      if (!nome || nome.length > 190) reply(400, { error: 'Informe seu nome completo.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 190) reply(400, { error: 'Informe um e-mail válido.' });
      if (!/^\d{11}$/.test(cpf)) reply(400, { error: 'Informe um CPF válido.' });
      if (!/^\d{10,11}$/.test(telefone)) reply(400, { error: 'Informe um telefone com DDD.' });
      if (senha.length < 8) reply(400, { error: 'A senha deve ter pelo menos 8 caracteres.' });
      const wanted = text(data.condominio).trim().toLocaleLowerCase('pt-BR');
      const target = db.condominios.find(c => c.nome.toLocaleLowerCase('pt-BR') === wanted);
      if (!target) reply(400, { error: `Selecione um condomínio cadastrado: ${db.condominios.map(c => c.nome).join(' ou ')}.` });
      if (db.users.some(u => u.email === email || u.telefone === telefone)) reply(409, { error: 'Este e-mail ou telefone já está cadastrado.' });
      const u: UserRow = { id: next('users'), nome, email, cpf, telefone, ...hashPassword(senha), tipo_usuario: tipo as Role, condominio_id: (target as { id: number }).id,
        unidade, email_verificado: 1, verificado: 1, certificado_status: 'aprovado', status: 'ativo', bio: '', especialidades: tipo === 'prestador' ? 'Reparos gerais' : '',
        avaliacao_media: 0, total_avaliacoes: 0, criado_em: stamp() };
      db.users.push(u);
      return { user: mobileUser(u), token: issueToken(u), verification_sent: true };
    }
    if (action === 'forgot_password') {
      const email = text(data.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) reply(400, { error: 'Informe um e-mail válido.' });
      return { message: 'Neste aparelho as contas ficam no banco de dados local, sem envio de e-mail. Peça à administração do condomínio para redefinir sua senha.' };
    }

    // Daqui em diante, toda operação exige o token de acesso.
    const bearer = /^Bearer\s+([a-f0-9]{64})$/i.exec(authorization);
    if (!bearer) reply(401, { error: 'Entre novamente para continuar.' });
    const tokenHash = sha256((bearer as RegExpExecArray)[1].toLowerCase());
    const session = db.sessions.find(s => s.token_hash === tokenHash && s.expira_em > stamp());
    const me = session && userById(session.user_id);
    if (!session || !me || me.status !== 'ativo') reply(401, { error: 'Sua sessão expirou. Entre novamente.' });
    const user = me as UserRow, uid = user.id;

    const visibleTickets = (): TicketRow[] => {
      const all = [...db.tickets].sort((a, b) => b.criado_em.localeCompare(a.criado_em));
      if (user.tipo_usuario === 'admin') return all;
      if (user.tipo_usuario === 'sindico') return manages(user, user.condominio_id) ? all.filter(t => t.condominio_id === user.condominio_id) : [];
      if (user.tipo_usuario === 'prestador') return all.filter(t => t.prestador_id === uid || (t.status === 'aberto' && !t.prestador_id));
      return all.filter(t => t.usuario_id === uid);
    };
    const contacts = () => db.users.filter(u => u.id !== uid && u.status === 'ativo' && u.tipo_usuario !== 'admin'
      && (user.tipo_usuario === 'admin' || u.condominio_id === user.condominio_id || u.tipo_usuario === 'prestador'
        || db.tickets.some(t => (t.usuario_id === uid && t.prestador_id === u.id) || (t.prestador_id === uid && t.usuario_id === u.id))));
    const chatOf = (id: number) => db.chats.find(c => c.id === id && c.membros.includes(uid));
    const lastMessage = (chat: ChatRow) => db.mensagens.filter(m => m.chat_id === chat.id).pop();
    const listChats = () => db.chats.filter(c => c.membros.includes(uid)).map(chat => {
      const other = userById(chat.membros.find(id => id !== uid) ?? 0), last = lastMessage(chat);
      return { id: chat.id, contato_id: other?.id ?? 0, contato_nome: other?.nome ?? 'Conversa', contato_tipo: other?.tipo_usuario ?? 'morador',
        ultimo_resumo: last ? clip(last.mensagem, 90) : '', nao_lidas: db.mensagens.filter(m => m.chat_id === chat.id && m.remetente_id !== uid && !m.lida_por.includes(uid)).length,
        updated_at: last?.created_at ?? chat.criado_em, chamado_id: chat.chamado_id };
    }).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const communityId = (source: Json) => {
      const wanted = int(source.condominio_id);
      if (user.tipo_usuario === 'admin' && wanted) { if (!condo(wanted)) reply(404, { error: 'Condomínio não encontrado.' }); return wanted; }
      return user.condominio_id;
    };
    const requireManager = (condominioId: number) => { if (!manages(user, condominioId)) reply(403, { error: 'Somente o síndico responsável ou a administração pode fazer isso.' }); };
    const requireAdmin = () => { if (user.tipo_usuario !== 'admin') reply(403, { error: 'Acesso restrito aos administradores.' }); };
    const pendingSyndics = () => db.users.filter(u => u.tipo_usuario === 'sindico' && u.certificado_status === 'pendente');
    const access = (condominioId: number) => ({
      role: user.tipo_usuario, manager: manages(user, condominioId), verified: user.verificado === 1, condominio_id: condominioId,
      condominios: user.tipo_usuario === 'admin' ? [...db.condominios].sort((a, b) => a.nome.localeCompare(b.nome)).map(c => ({ id: c.id, nome: c.nome })) : [],
      pending_verifications: user.tipo_usuario === 'admin' ? pendingSyndics().length : 0,
    });

    switch (action) {
      case 'logout':
        db.sessions = db.sessions.filter(s => s.token_hash !== tokenHash);
        return { ok: true };
      case 'resend_verification':
        return { message: 'Seu e-mail já foi confirmado.' };
      case 'bootstrap': {
        const cond = communityId(query), manager = manages(user, cond), c = condo(cond);
        const areas = db.areas.filter(a => a.condominio_id === cond);
        const notices = db.comunicados.filter(n => n.condominio_id === cond && (manager || n.status === 'publicado'))
          .sort((a, b) => b.criado_em.localeCompare(a.criado_em))
          .map(n => ({ id: n.id, titulo: n.titulo, conteudo: n.conteudo, autor_nome: userById(n.autor_id)?.nome ?? 'Administração', criado_em: n.criado_em, status: n.status,
            lido_em: db.leituras.find(r => r.comunicado_id === n.id && r.user_id === uid)?.lido_em ?? null }));
        const reservations = db.reservas.filter(r => areas.some(a => a.id === r.area_id) && (r.status === 'confirmada' || r.usuario_id === uid))
          .sort((a, b) => a.inicio.localeCompare(b.inicio))
          .map(r => ({ ...r, area_nome: areas.find(a => a.id === r.area_id)?.nome ?? 'Espaço', responsavel: userById(r.usuario_id)?.nome ?? '' }));
        return {
          user: mobileUser(user), tickets: visibleTickets(), chats: listChats(),
          contacts: contacts().map(u => ({ id: u.id, nome: u.nome, tipo_usuario: u.tipo_usuario })),
          notices, notifications: db.notificacoes.filter(n => n.user_id === uid).sort((a, b) => b.criado_em.localeCompare(a.criado_em) || b.id - a.id).slice(0, 50),
          areas: user.tipo_usuario === 'prestador' ? [] : areas, reservations: user.tipo_usuario === 'prestador' ? [] : reservations,
          community: c ? { nome: c.nome, descricao: c.descricao, regras: c.regras, contato: c.contato, endereco: c.endereco, cidade: c.cidade, estado: c.estado } : null,
          access: access(cond),
        };
      }
      case 'providers': {
        const q = text(query.q).trim().toLocaleLowerCase('pt-BR').slice(0, 190);
        return { providers: db.users.filter(u => u.tipo_usuario === 'prestador' && u.status === 'ativo' && `${u.nome} ${u.especialidades}`.toLocaleLowerCase('pt-BR').includes(q))
          .map(u => ({ id: u.id, nome: u.nome, especialidades: u.especialidades, bio: u.bio, avaliacao_media: u.avaliacao_media, total_avaliacoes: u.total_avaliacoes })) };
      }
      case 'create_ticket': {
        if (user.tipo_usuario !== 'morador') reply(403, { error: 'Somente moradores abrem chamados.' });
        const categoria = text(data.categoria), prioridade = text(data.prioridade);
        if (!categories.includes(categoria) || !priorities.includes(prioridade)) reply(400, { error: 'Categoria ou prioridade inválida.' });
        const titulo = text(data.titulo).trim(), descricao = text(data.descricao).trim(), local = text(data.local_problema).trim(), dia = text(data.data_servico);
        if (!titulo || !descricao || !local || titulo.length > 190 || descricao.length > 10000 || local.length > 255) reply(400, { error: 'Preencha o título, a descrição e o local.' });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) reply(400, { error: 'Selecione uma data válida.' });
        const id = next('tickets');
        const ticket: TicketRow = { id, usuario_id: uid, condominio_id: user.condominio_id, prestador_id: null, titulo, descricao, categoria, prioridade, status: 'aberto',
          protocolo: `CP-${stamp().slice(0, 10).replace(/-/g, '')}-${String(id).padStart(4, '0')}`, local_problema: local, data_servico: dia, criado_em: stamp() };
        db.tickets.push(ticket);
        history(ticket, uid, 'aberto', 'Chamado aberto.');
        for (const syndic of syndicsOf(user.condominio_id)) notify(syndic.id, 'Novo chamado no condomínio', `${user.nome} abriu o chamado "${titulo}".`, { chamado_id: id, tipo: 'chamado' });
        return { ticket };
      }
      case 'ticket_status': {
        const ticket = db.tickets.find(t => t.id === int(data.id)), status = text(data.status);
        const owner = ticket?.usuario_id === uid, syndic = !!ticket && manages(user, ticket.condominio_id) && user.tipo_usuario !== 'admin';
        if (ticket && status === 'cancelado' && (owner || syndic) && ['aberto', 'andamento'].includes(ticket.status)) {
          ticket.status = 'cancelado'; history(ticket, uid, 'cancelado', `Chamado cancelado por ${user.nome}.`);
          for (const id of [ticket.usuario_id, ticket.prestador_id]) if (id && id !== uid) notify(id, 'Chamado cancelado', `O chamado "${ticket.titulo}" foi cancelado.`, { chamado_id: ticket.id, tipo: 'chamado' });
          return { ok: true };
        }
        if (ticket && status === 'concluido' && ticket.prestador_id === uid && ticket.status === 'andamento') {
          ticket.status = 'concluido'; history(ticket, uid, 'concluido', `Atendimento concluído por ${user.nome}.`);
          notify(ticket.usuario_id, 'Chamado concluído', `${user.nome} concluiu o chamado "${ticket.titulo}".`, { chamado_id: ticket.id, tipo: 'chamado' });
          return { ok: true };
        }
        return reply(403, { error: 'Você não pode alterar este chamado.' });
      }
      case 'accept_ticket': {
        const ticket = db.tickets.find(t => t.id === int(data.id));
        if (user.tipo_usuario !== 'prestador') reply(403, { error: 'Somente prestadores aceitam chamados.' });
        if (!ticket || ticket.status !== 'aberto' || ticket.prestador_id) reply(409, { error: 'Este chamado não está mais disponível.' });
        const t = ticket as TicketRow;
        t.prestador_id = uid; t.status = 'andamento'; history(t, uid, 'andamento', `Atendimento aceito por ${user.nome}.`);
        let chat = db.chats.find(c => c.chamado_id === t.id);
        if (!chat) { chat = { id: next('chats'), chamado_id: t.id, membros: [t.usuario_id, uid], criado_em: stamp() }; db.chats.push(chat); }
        else if (!chat.membros.includes(uid)) chat.membros.push(uid);
        notify(t.usuario_id, 'Seu chamado está em boas mãos', `${user.nome} aceitou o chamado "${t.titulo}".`, { chamado_id: t.id, tipo: 'chamado' });
        return { chat_id: chat.id };
      }
      case 'open_chat': {
        const other = contacts().find(u => u.id === int(data.usuario_id));
        if (!other) reply(403, { error: 'Você não pode iniciar uma conversa com este usuário.' });
        const target = (other as UserRow).id;
        let chat = db.chats.find(c => !c.chamado_id && c.membros.length === 2 && c.membros.includes(uid) && c.membros.includes(target));
        if (!chat) { chat = { id: next('chats'), chamado_id: null, membros: [uid, target], criado_em: stamp() }; db.chats.push(chat); }
        return { chat_id: chat.id };
      }
      case 'messages': {
        const chat = chatOf(int(query.chat_id));
        if (!chat) reply(404, { error: 'Conversa não encontrada.' });
        const list = db.mensagens.filter(m => m.chat_id === (chat as ChatRow).id);
        for (const m of list) if (m.remetente_id !== uid && !m.lida_por.includes(uid)) m.lida_por.push(uid);
        for (const n of db.notificacoes) if (n.user_id === uid && n.chat_id === (chat as ChatRow).id) n.lida = 1;
        return { messages: list.map(m => ({ id: m.id, chat_id: m.chat_id, remetente_id: m.remetente_id, remetente_nome: userById(m.remetente_id)?.nome ?? '', mensagem: m.mensagem,
          created_at: m.created_at, lida_por_todos: (chat as ChatRow).membros.every(id => id === m.remetente_id || m.lida_por.includes(id)) ? 1 : 0 })) };
      }
      case 'send_message': {
        const chat = chatOf(int(data.chat_id)), mensagem = text(data.mensagem).trim();
        if (!chat || !mensagem || mensagem.length > 4000) reply(422, { error: 'Mensagem vazia, muito longa ou conversa indisponível.' });
        const c = chat as ChatRow;
        db.mensagens.push({ id: next('mensagens'), chat_id: c.id, remetente_id: uid, mensagem, created_at: stamp(), lida_por: [] });
        for (const id of c.membros) if (id !== uid) notify(id, `Nova mensagem de ${user.nome}`, mensagem, { chat_id: c.id, tipo: 'chat' });
        return { ok: true };
      }
      case 'reserve': {
        if (user.tipo_usuario === 'prestador') reply(403, { error: 'Prestadores não fazem reservas.' });
        const area = db.areas.find(a => a.id === int(data.area_id));
        if (!area || (area.condominio_id !== user.condominio_id && !manages(user, area.condominio_id))) reply(404, { error: 'Espaço indisponível.' });
        const parse = (value: string) => { const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2})?$/.exec(value); return m ? `${m[1]} ${m[2]}:00` : ''; };
        const inicio = parse(text(data.inicio)), fim = parse(text(data.fim)), observacao = text(data.observacao).trim();
        const start = new Date(inicio.replace(' ', 'T')), end = new Date(fim.replace(' ', 'T'));
        if (!inicio || !fim || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) reply(400, { error: 'Selecione um espaço e um período válido.' });
        if (start <= now() || end <= start || end.getTime() - start.getTime() > 86400000) reply(400, { error: 'Escolha um período futuro de até 24 horas, com término após o início.' });
        if (observacao.length > 500) reply(400, { error: 'A observação pode ter até 500 caracteres.' });
        if (db.reservas.some(r => r.area_id === (area as { id: number }).id && r.status === 'confirmada' && r.inicio < fim && r.fim > inicio)) {
          reply(409, { error: 'Este horário já está reservado. Escolha outro período.' });
        }
        const id = next('reservas');
        db.reservas.push({ id, area_id: (area as { id: number }).id, usuario_id: uid, inicio, fim, status: 'confirmada', observacao });
        return { id };
      }
      case 'cancel_reservation': {
        const r = db.reservas.find(row => row.id === int(data.id)), area = r && db.areas.find(a => a.id === r.area_id);
        if (!r || !area || (r.usuario_id !== uid && !manages(user, area.condominio_id))) reply(403, { error: 'Você não pode cancelar esta reserva.' });
        (r as { status: string }).status = 'cancelada';
        return { ok: true };
      }
      case 'read_notice': {
        const id = int(data.id);
        if (id && !db.leituras.some(r => r.comunicado_id === id && r.user_id === uid)) db.leituras.push({ id: next('leituras'), comunicado_id: id, user_id: uid, lido_em: stamp() });
        return { ok: true };
      }
      case 'read_notification': {
        const id = int(data.id);
        for (const n of db.notificacoes) if (n.user_id === uid && (!id || n.id === id)) n.lida = 1;
        return { ok: true };
      }
      case 'profile': {
        const nome = text(data.nome).trim(), telefone = text(data.telefone).replace(/\D/g, '');
        if (!nome) reply(400, { error: 'Informe seu nome.' });
        if (!/^\d{10,11}$/.test(telefone)) reply(400, { error: 'Informe um telefone com DDD.' });
        if (db.users.some(u => u.id !== uid && u.telefone === telefone)) reply(409, { error: 'Este e-mail ou telefone já está cadastrado.' });
        user.nome = nome.slice(0, 190); user.telefone = telefone;
        return { user: mobileUser(user) };
      }
      case 'save_notice': {
        const cond = communityId(data); requireManager(cond);
        const titulo = text(data.titulo).trim(), conteudo = text(data.conteudo).trim(), status = text(data.status) as LocalState['comunicados'][number]['status'];
        if (!titulo || !conteudo || titulo.length > 190 || conteudo.length > 15000) reply(400, { error: 'Informe o título e o conteúdo.' });
        if (!['publicado', 'rascunho', 'arquivado'].includes(status)) reply(400, { error: 'Selecione uma situação válida.' });
        const id = int(data.id);
        let notice = id ? db.comunicados.find(n => n.id === id && n.condominio_id === cond) : undefined;
        if (id && !notice) reply(404, { error: 'Comunicado não encontrado.' });
        const wasPublished = notice?.status === 'publicado';
        if (notice) Object.assign(notice, { titulo, conteudo, status });
        else { notice = { id: next('comunicados'), condominio_id: cond, autor_id: uid, titulo, conteudo, status, criado_em: stamp() }; db.comunicados.push(notice); }
        if (status === 'publicado' && !wasPublished) {
          for (const u of db.users) if (u.condominio_id === cond && u.id !== uid && u.status === 'ativo' && u.tipo_usuario !== 'admin') notify(u.id, 'Novo comunicado', titulo, { tipo: 'comunicado' });
        }
        return { id: notice.id };
      }
      case 'delete_notice': {
        const notice = db.comunicados.find(n => n.id === int(data.id));
        if (!notice) reply(404, { error: 'Comunicado não encontrado.' });
        requireManager((notice as { condominio_id: number }).condominio_id);
        db.comunicados = db.comunicados.filter(n => n !== notice);
        db.leituras = db.leituras.filter(r => r.comunicado_id !== (notice as { id: number }).id);
        return { ok: true };
      }
      case 'save_community': {
        const cond = communityId(data); requireManager(cond);
        const c = condo(cond) as LocalState['condominios'][number];
        c.descricao = text(data.descricao).trim().slice(0, 5000); c.regras = text(data.regras).trim().slice(0, 10000); c.contato = text(data.contato).trim().slice(0, 500);
        return { ok: true };
      }
      case 'join_ticket_chat': {
        if (user.tipo_usuario !== 'sindico') reply(403, { error: 'Somente o síndico responsável pode entrar nesta conversa.' });
        const ticket = db.tickets.find(t => t.id === int(data.id)), chat = ticket && db.chats.find(c => c.chamado_id === ticket.id);
        if (!ticket || !chat || !manages(user, ticket.condominio_id)) reply(403, { error: 'Não foi possível entrar nesta conversa. Verifique o condomínio e o chamado.' });
        if (!(chat as ChatRow).membros.includes(uid)) (chat as ChatRow).membros.push(uid);
        return { chat_id: (chat as ChatRow).id };
      }
      case 'admin_overview': {
        requireAdmin();
        const count = (role: Role) => db.users.filter(u => u.tipo_usuario === role).length;
        return {
          totals: { total_usuarios: db.users.length, moradores: count('morador'), profissionais: count('prestador'), sindicos: count('sindico'), condominios: db.condominios.length,
            total_chamados: db.tickets.length, chamados_ativos: db.tickets.filter(t => t.status === 'andamento').length, chamados_abertos: db.tickets.filter(t => t.status === 'aberto').length,
            chamados_concluidos: db.tickets.filter(t => t.status === 'concluido').length, reservas: db.reservas.filter(r => r.status === 'confirmada').length, comunicados: db.comunicados.length },
          by_condominio: db.condominios.map(c => ({ id: c.id, nome: c.nome, usuarios: db.users.filter(u => u.condominio_id === c.id).length, chamados: db.tickets.filter(t => t.condominio_id === c.id).length })),
          activity: [...db.historico].sort((a, b) => b.criado_em.localeCompare(a.criado_em) || b.id - a.id).slice(0, 10).map(h => ({ id: h.id, chamado_id: h.chamado_id, observacao: h.observacao,
            status_novo: h.status_novo, usuario_nome: userById(h.usuario_id)?.nome ?? null, titulo: db.tickets.find(t => t.id === h.chamado_id)?.titulo ?? '', criado_em: h.criado_em })),
          pending: pendingSyndics().map(u => ({ id: u.id, nome: u.nome, email: u.email, telefone: u.telefone, condominio: condo(u.condominio_id)?.nome ?? '', unidade: u.unidade,
            certificado_status: u.certificado_status, criado_em: u.criado_em, tem_certificado: 1 })),
        };
      }
      case 'admin_users': {
        requireAdmin();
        const q = text(query.q).trim().toLocaleLowerCase('pt-BR').slice(0, 190);
        return { users: db.users.filter(u => `${u.nome} ${u.email} ${u.tipo_usuario}`.toLocaleLowerCase('pt-BR').includes(q)).slice(0, 300)
          .map(u => ({ id: u.id, nome: u.nome, email: u.email, tipo_usuario: u.tipo_usuario, status: u.status, certificado_status: u.certificado_status,
            verificado: u.verificado, email_verificado: u.email_verificado, criado_em: u.criado_em })) };
      }
      case 'verify_syndic': {
        requireAdmin();
        const target = db.users.find(u => u.id === int(data.user_id) && u.tipo_usuario === 'sindico'), status = text(data.status);
        if (!target || !['aprovado', 'rejeitado'].includes(status)) reply(422, { error: 'A verificação não foi permitida.' });
        const t = target as UserRow;
        t.certificado_status = status; t.verificado = status === 'aprovado' ? 1 : 0;
        notify(t.id, status === 'aprovado' ? 'Certificado aprovado' : 'Certificado recusado',
          status === 'aprovado' ? 'Sua gestão do condomínio foi liberada no CondoConnect.' : 'Envie um novo certificado de síndico pelo site.', { tipo: 'verificacao' });
        return { ok: true };
      }
      default:
        return reply(404, { error: 'Operação não encontrada.' });
    }
  }

  /** Mesmo formato do fetch: o ApiClient usa só status e json(). */
  const localFetch = async (input: unknown, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const db = await ready();
    if (options.latencyMs) await new Promise(resolve => setTimeout(resolve, options.latencyMs));
    const url = String(input), query = parseQuery(url), method = (init.method || 'GET').toUpperCase();
    const headers = init.headers || {}, authorization = Object.entries(headers).find(([key]) => key.toLowerCase() === 'authorization')?.[1] || '';
    let status = 200, body: Json;
    const before = JSON.stringify(db);
    try {
      let data: Json = {};
      if (method === 'POST') {
        try { data = JSON.parse(typeof init.body === 'string' && init.body ? init.body : '{}'); } catch { reply(400, { error: 'JSON inválido.' }); }
        if (!data || typeof data !== 'object' || Array.isArray(data)) reply(400, { error: 'JSON inválido.' });
      }
      body = handle(db, method, query.action || 'bootstrap', query, data, authorization);
      if (['register', 'create_ticket', 'reserve', 'send_message'].includes(query.action)) status = 201;
    } catch (error) {
      if (!(error instanceof Reply)) throw error;
      status = error.status; body = error.body;
    }
    // Grava no SQLite sempre que a operação mudou alguma tabela (inclusive marcar mensagens como lidas).
    if (JSON.stringify(db) !== before) await persist();
    const payload = JSON.parse(JSON.stringify(body));
    return { status, ok: status >= 200 && status < 300, json: async () => payload, text: async () => JSON.stringify(payload) };
  };

  return {
    fetch: localFetch as unknown as typeof fetch,
    /** Apaga tudo e volta aos dados de exemplo. */
    async reset() { await saving.catch(() => {}); await store.clear(); state = createSeed(now()); await persist(); },
    ready,
  };
}

export { TABLES };
