import type { Role, TicketStatus, NoticeStatus } from '../types';
import { randomHex, sha256 } from './sha256';

/** Tabelas do banco local. Cada registro vira uma linha da tabela de mesmo nome no SQLite. */
export type CondominioRow = { id: number; nome: string; descricao: string; regras: string; contato: string; endereco: string; cidade: string; estado: string };
export type UserRow = {
  id: number; nome: string; email: string; cpf: string; telefone: string; senha_hash: string; senha_sal: string;
  tipo_usuario: Role; condominio_id: number; unidade: string; email_verificado: number; verificado: number;
  certificado_status: string; status: string; bio: string; especialidades: string; avaliacao_media: number; total_avaliacoes: number; criado_em: string;
};
export type SessionRow = { id: number; user_id: number; token_hash: string; expira_em: string };
export type TicketRow = {
  id: number; usuario_id: number; condominio_id: number; prestador_id: number | null; titulo: string; descricao: string;
  categoria: string; prioridade: string; status: TicketStatus; protocolo: string; local_problema: string; data_servico: string; criado_em: string;
};
export type HistoryRow = { id: number; chamado_id: number; usuario_id: number; status_novo: string; observacao: string; criado_em: string };
export type ChatRow = { id: number; chamado_id: number | null; membros: number[]; criado_em: string };
export type MessageRow = { id: number; chat_id: number; remetente_id: number; mensagem: string; created_at: string; lida_por: number[] };
export type NoticeRow = { id: number; condominio_id: number; autor_id: number; titulo: string; conteudo: string; status: NoticeStatus; criado_em: string };
export type NoticeReadRow = { id: number; comunicado_id: number; user_id: number; lido_em: string };
export type NotificationRow = { id: number; user_id: number; titulo: string; mensagem: string; lida: number; criado_em: string; chamado_id: number | null; chat_id: number | null; tipo: string };
export type AreaRow = { id: number; condominio_id: number; nome: string; descricao: string; capacidade: number; regras: string };
export type ReservationRow = { id: number; area_id: number; usuario_id: number; inicio: string; fim: string; status: string; observacao: string };

export const TABLES = ['condominios', 'users', 'sessions', 'tickets', 'historico', 'chats', 'mensagens', 'comunicados', 'leituras', 'notificacoes', 'areas', 'reservas'] as const;
export type TableName = typeof TABLES[number];
export type LocalState = {
  version: 1; seq: Record<TableName, number>;
  condominios: CondominioRow[]; users: UserRow[]; sessions: SessionRow[]; tickets: TicketRow[]; historico: HistoryRow[];
  chats: ChatRow[]; mensagens: MessageRow[]; comunicados: NoticeRow[]; leituras: NoticeReadRow[];
  notificacoes: NotificationRow[]; areas: AreaRow[]; reservas: ReservationRow[];
};

/** Data e hora no formato do MySQL (AAAA-MM-DD HH:MM:SS), no fuso do aparelho. */
export function sqlDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}
export function hashPassword(password: string, salt = randomHex(32)) { return { senha_sal: salt, senha_hash: sha256(`${salt}:${password}`) }; }

/** Senha de todas as contas de exemplo. */
export const SAMPLE_PASSWORD = 'Condo@2026';
export const SAMPLE_ACCOUNTS: { nivel: string; email: string }[] = [
  { nivel: 'Administrador', email: 'admin@condo.com' },
  { nivel: 'Síndico', email: 'sindico@condo.com' },
  { nivel: 'Morador', email: 'morador@condo.com' },
  { nivel: 'Prestador', email: 'prestador@condo.com' },
];

/** Dados iniciais do banco local, com datas relativas ao primeiro uso. */
export function createSeed(now = new Date()): LocalState {
  const at = (days: number, hour: number, minute = 0) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(hour, minute, 0, 0); return sqlDateTime(d); };
  const day = (days: number) => at(days, 12).slice(0, 10);
  const user = (id: number, nome: string, email: string, tipo: Role, condominio_id: number, unidade: string, extra: Partial<UserRow> = {}): UserRow => ({
    id, nome, email, cpf: String(10000000000 + id * 7919).slice(0, 11), telefone: `119${String(80000000 + id * 1111).slice(0, 8)}`,
    ...hashPassword(SAMPLE_PASSWORD), tipo_usuario: tipo, condominio_id, unidade, email_verificado: 1, verificado: 1,
    certificado_status: 'aprovado', status: 'ativo', bio: '', especialidades: '', avaliacao_media: 0, total_avaliacoes: 0, criado_em: at(-60 + id, 9), ...extra,
  });
  const state: LocalState = {
    version: 1,
    seq: {} as Record<TableName, number>,
    condominios: [
      { id: 1, nome: 'Residencial Jardim das Flores', descricao: 'Um lugar para viver bem, com áreas verdes, lazer e uma comunidade unida.', regras: 'Silêncio das 22h às 7h.\nReservas de espaços com pelo menos 24 horas de antecedência.\nAnimais de estimação sempre na guia nas áreas comuns.', contato: 'Portaria: (11) 3456-7890 · administracao@jardimdasflores.com.br', endereco: 'Rua das Hortênsias, 250', cidade: 'São Paulo', estado: 'SP' },
      { id: 2, nome: 'Edifício Bela Vista', descricao: 'Edifício residencial com 48 apartamentos no centro de Campinas.', regras: 'Mudanças somente de segunda a sábado, das 8h às 18h.', contato: 'Portaria: (19) 3232-1010', endereco: 'Av. Francisco Glicério, 1200', cidade: 'Campinas', estado: 'SP' },
    ],
    users: [
      user(1, 'Ana Ribeiro', 'admin@condo.com', 'admin', 1, 'Administração'),
      user(2, 'Carlos Mendes', 'sindico@condo.com', 'sindico', 1, 'Bloco A · 001'),
      user(3, 'Mariana Souza', 'morador@condo.com', 'morador', 1, 'Bloco A · 101'),
      user(4, 'João Pereira', 'joao@condo.com', 'morador', 1, 'Bloco B · 203'),
      user(5, 'Roberto Lima', 'prestador@condo.com', 'prestador', 1, '', { especialidades: 'Elétrica · Reparos gerais', bio: 'Eletricista há 12 anos. Instalações, manutenção e pequenos reparos com cuidado e pontualidade.', avaliacao_media: 4.9, total_avaliacoes: 27 }),
      user(6, 'Fernanda Alves', 'fernanda@condo.com', 'prestador', 1, '', { especialidades: 'Hidráulica · Limpeza', bio: 'Vazamentos, desentupimentos e manutenção hidráulica preventiva.', avaliacao_media: 4.8, total_avaliacoes: 19 }),
      user(7, 'Paula Martins', 'paula@condo.com', 'sindico', 2, 'Apto 1201', { verificado: 0, certificado_status: 'pendente' }),
      user(8, 'Lucas Rocha', 'lucas@condo.com', 'morador', 2, 'Apto 304'),
    ],
    sessions: [],
    tickets: [
      { id: 1, usuario_id: 3, condominio_id: 1, prestador_id: 5, titulo: 'Lâmpada do corredor queimada', descricao: 'A lâmpada do corredor do 1º andar, perto do elevador, queimou e o corredor fica escuro à noite.', categoria: 'Elétrica', prioridade: 'Média', status: 'andamento', protocolo: 'CP-0001', local_problema: 'Bloco A, 1º andar', data_servico: day(1), criado_em: at(-2, 9, 15) },
      { id: 2, usuario_id: 3, condominio_id: 1, prestador_id: null, titulo: 'Vazamento na torneira da piscina', descricao: 'A torneira do chuveiro da área da piscina continua pingando mesmo fechada.', categoria: 'Hidráulica', prioridade: 'Alta', status: 'aberto', protocolo: 'CP-0002', local_problema: 'Área da piscina', data_servico: day(2), criado_em: at(-1, 18, 40) },
      { id: 3, usuario_id: 4, condominio_id: 1, prestador_id: 5, titulo: 'Portão da garagem fazendo barulho', descricao: 'O portão da garagem range alto ao abrir e fechar.', categoria: 'Reparos gerais', prioridade: 'Baixa', status: 'concluido', protocolo: 'CP-0003', local_problema: 'Garagem, entrada principal', data_servico: day(-5), criado_em: at(-8, 10, 5) },
      { id: 4, usuario_id: 4, condominio_id: 1, prestador_id: null, titulo: 'Interfone sem som', descricao: 'O interfone do apartamento chama, mas não sai som quando atendo.', categoria: 'Segurança', prioridade: 'Média', status: 'aberto', protocolo: 'CP-0004', local_problema: 'Bloco B, apto 203', data_servico: day(3), criado_em: at(0, 8, 20) },
      { id: 5, usuario_id: 8, condominio_id: 2, prestador_id: null, titulo: 'Infiltração no teto do banheiro', descricao: 'Mancha de umidade crescendo no teto do banheiro social.', categoria: 'Hidráulica', prioridade: 'Alta', status: 'aberto', protocolo: 'CP-0005', local_problema: 'Apto 304', data_servico: day(2), criado_em: at(-1, 11, 0) },
    ],
    historico: [
      { id: 1, chamado_id: 3, usuario_id: 4, status_novo: 'aberto', observacao: 'Chamado aberto.', criado_em: at(-8, 10, 5) },
      { id: 2, chamado_id: 3, usuario_id: 5, status_novo: 'andamento', observacao: 'Atendimento aceito por Roberto Lima.', criado_em: at(-7, 9) },
      { id: 3, chamado_id: 3, usuario_id: 5, status_novo: 'concluido', observacao: 'Dobradiças lubrificadas e roldana trocada.', criado_em: at(-5, 16, 30) },
      { id: 4, chamado_id: 1, usuario_id: 3, status_novo: 'aberto', observacao: 'Chamado aberto.', criado_em: at(-2, 9, 15) },
      { id: 5, chamado_id: 1, usuario_id: 5, status_novo: 'andamento', observacao: 'Atendimento aceito por Roberto Lima.', criado_em: at(-1, 10, 2) },
      { id: 6, chamado_id: 2, usuario_id: 3, status_novo: 'aberto', observacao: 'Chamado aberto.', criado_em: at(-1, 18, 40) },
      { id: 7, chamado_id: 4, usuario_id: 4, status_novo: 'aberto', observacao: 'Chamado aberto.', criado_em: at(0, 8, 20) },
      { id: 8, chamado_id: 5, usuario_id: 8, status_novo: 'aberto', observacao: 'Chamado aberto.', criado_em: at(-1, 11) },
    ],
    chats: [
      { id: 1, chamado_id: 1, membros: [3, 5], criado_em: at(-1, 10, 2) },
      { id: 2, chamado_id: null, membros: [3, 2], criado_em: at(-3, 19) },
      { id: 3, chamado_id: 3, membros: [4, 5], criado_em: at(-7, 9) },
    ],
    mensagens: [
      { id: 1, chat_id: 1, remetente_id: 5, mensagem: 'Olá, Mariana! Aceitei o chamado da lâmpada do corredor. Posso passar amanhã às 10h?', created_at: at(-1, 10, 5), lida_por: [3] },
      { id: 2, chat_id: 1, remetente_id: 3, mensagem: 'Pode sim, Roberto. Obrigada!', created_at: at(-1, 10, 20), lida_por: [5] },
      { id: 3, chat_id: 1, remetente_id: 5, mensagem: 'Combinado. Vou levar a lâmpada de LED e o reator, caso precise trocar.', created_at: at(-1, 10, 24), lida_por: [] },
      { id: 4, chat_id: 2, remetente_id: 3, mensagem: 'Oi, Carlos! A reunião de condomínio deste mês vai ser presencial?', created_at: at(-3, 19), lida_por: [2] },
      { id: 5, chat_id: 2, remetente_id: 2, mensagem: 'Oi, Mariana! Vai sim, no salão de festas, às 19h30. Publiquei o comunicado.', created_at: at(-3, 19, 25), lida_por: [3] },
      { id: 6, chat_id: 3, remetente_id: 5, mensagem: 'Serviço concluído, João. O portão já está abrindo sem barulho.', created_at: at(-5, 16, 31), lida_por: [4] },
    ],
    comunicados: [
      { id: 1, condominio_id: 1, autor_id: 2, titulo: 'Assembleia geral ordinária', conteudo: 'Convidamos todos os moradores para a assembleia geral no salão de festas, na próxima quinta-feira, às 19h30. Pauta: prestação de contas, manutenção da fachada e regras da piscina.', status: 'publicado', criado_em: at(-3, 18) },
      { id: 2, condominio_id: 1, autor_id: 2, titulo: 'Manutenção dos elevadores', conteudo: 'Na segunda-feira, das 8h às 12h, os elevadores do Bloco A passarão por manutenção preventiva. Pedimos a compreensão de todos.', status: 'publicado', criado_em: at(-1, 9) },
      { id: 3, condominio_id: 1, autor_id: 2, titulo: 'Nova regra para o uso da churrasqueira', conteudo: 'Rascunho: horário de uso até as 22h e limpeza obrigatória após o uso.', status: 'rascunho', criado_em: at(0, 7) },
      { id: 4, condominio_id: 2, autor_id: 1, titulo: 'Bem-vindos ao CondoConnect', conteudo: 'A partir deste mês, chamados, reservas e comunicados do Edifício Bela Vista acontecem pelo aplicativo.', status: 'publicado', criado_em: at(-6, 10) },
    ],
    leituras: [{ id: 1, comunicado_id: 1, user_id: 4, lido_em: at(-2, 8) }],
    notificacoes: [
      { id: 1, user_id: 3, titulo: 'Seu chamado está em boas mãos', mensagem: 'Roberto Lima aceitou o chamado "Lâmpada do corredor queimada".', lida: 0, criado_em: at(-1, 10, 2), chamado_id: 1, chat_id: null, tipo: 'chamado' },
      { id: 2, user_id: 3, titulo: 'Nova mensagem de Roberto Lima', mensagem: 'Combinado. Vou levar a lâmpada de LED e o reator, caso precise trocar.', lida: 0, criado_em: at(-1, 10, 24), chamado_id: null, chat_id: 1, tipo: 'chat' },
      { id: 3, user_id: 2, titulo: 'Novo chamado no condomínio', mensagem: 'João Pereira abriu o chamado "Interfone sem som".', lida: 0, criado_em: at(0, 8, 20), chamado_id: 4, chat_id: null, tipo: 'chamado' },
      { id: 4, user_id: 1, titulo: 'Síndico aguardando verificação', mensagem: 'Paula Martins enviou o certificado de síndico do Edifício Bela Vista.', lida: 0, criado_em: at(-2, 14), chamado_id: null, chat_id: null, tipo: 'verificacao' },
      { id: 5, user_id: 4, titulo: 'Chamado concluído', mensagem: 'Roberto Lima concluiu o chamado "Portão da garagem fazendo barulho".', lida: 1, criado_em: at(-5, 16, 30), chamado_id: 3, chat_id: null, tipo: 'chamado' },
    ],
    areas: [
      { id: 1, condominio_id: 1, nome: 'Salão de festas', descricao: 'Espaço climatizado com cozinha de apoio, mesas e cadeiras.', capacidade: 60, regras: 'Uso até as 23h. Entregue o salão limpo e organizado.' },
      { id: 2, condominio_id: 1, nome: 'Churrasqueira', descricao: 'Área coberta com churrasqueira, pia e geladeira.', capacidade: 20, regras: 'Uso até as 22h. Recolha o lixo ao sair.' },
      { id: 3, condominio_id: 1, nome: 'Quadra poliesportiva', descricao: 'Quadra para futebol, vôlei e basquete.', capacidade: 14, regras: 'Reservas de até 2 horas por morador.' },
      { id: 4, condominio_id: 2, nome: 'Salão de festas', descricao: 'Salão no térreo com copa.', capacidade: 30, regras: 'Uso até as 22h.' },
    ],
    reservas: [
      { id: 1, area_id: 2, usuario_id: 4, inicio: at(3, 12), fim: at(3, 16), status: 'confirmada', observacao: 'Aniversário da minha filha' },
      { id: 2, area_id: 1, usuario_id: 3, inicio: at(7, 19), fim: at(7, 23), status: 'confirmada', observacao: 'Confraternização da família' },
    ],
  };
  for (const table of TABLES) state.seq[table] = Math.max(0, ...(state[table] as { id: number }[]).map(row => row.id));
  return state;
}
