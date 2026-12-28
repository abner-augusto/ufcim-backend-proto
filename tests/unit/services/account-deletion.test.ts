import { describe, it, expect, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { createDb } from '@/db/client';
import { UserAdminService } from '@/services/user-admin.service';
import { UserService } from '@/services/user.service';
import { spaceRoutes } from '@/routes/spaces';
import type { AppEnv, Env } from '@/types/env';
import type { JwtPayload } from '@/types/auth';
import { createSqliteD1, sqlite } from '../helpers/d1-sqlite';

const T = '2026-01-01T00:00:00.000Z';
const NAME = 'Joana Prado';
const EMAIL = 'joana.prado@alu.ufc.br';
const REGISTRATION = '552233';
const CONTACT = '85 99999-0000';

let d1: D1Database;
let raw: ReturnType<typeof createSqliteD1>['raw'];

function seed() {
  ({ d1, raw } = createSqliteD1());
  raw.exec(`
    INSERT INTO departments (id, name, campus, created_at, updated_at) VALUES ('iaud', 'IAUD', 'Benfica', '${T}', '${T}');
    INSERT INTO users (id, name, registration, role, department, email, is_master_admin, created_at, updated_at) VALUES
      ('admin', 'Admin', NULL, 'staff', 'iaud', 'admin@ufc.br', 1, '${T}', '${T}'),
      ('joana', '${NAME}', '${REGISTRATION}', 'student', 'iaud', 'Joana.Prado@alu.ufc.br', 0, '${T}', '${T}'),
      ('outra', 'Outra Pessoa', '998877', 'student', 'iaud', 'outra@alu.ufc.br', 0, '${T}', '${T}');
    INSERT INTO spaces (id, name, number, type, block, campus, department, capacity, created_at, updated_at)
      VALUES ('sala', 'Sala', 'B1-01', 'classroom', 'Bloco 1', 'Benfica', 'iaud', 30, '${T}', '${T}');
    INSERT INTO user_credentials (user_id, password_hash, password_updated_at) VALUES ('joana', 'h1', '${T}'), ('outra', 'h2', '${T}');
    INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, user_agent, created_at)
      VALUES ('t1', 'joana', 'th1', '${T}', 'Firefox', '${T}'), ('t2', 'outra', 'th2', '${T}', 'Firefox', '${T}');
    INSERT INTO invitations (id, email, role, name, registration, department, token_hash, invited_by, expires_at, accepted_at, accepted_user_id, created_at)
      VALUES ('i1', '${EMAIL}', 'student', '${NAME}', '${REGISTRATION}', 'iaud', 'ih1', 'admin', '${T}', '${T}', 'joana', '${T}');
    INSERT INTO invitation_requests (id, name, email, status, created_at, reviewed_by, invitation_id)
      VALUES ('r1', '${NAME}', '${EMAIL}', 'approved', '${T}', 'admin', 'i1');
    INSERT INTO notifications (id, user_id, title, message, type, created_at) VALUES
      ('n1', 'joana', 'Oi', 'Oi', 'confirmed', '${T}'),
      ('n2', 'outra', 'Reserva', '${NAME} reservou o espaço B1-01 para você.', 'confirmed', '${T}');
    INSERT INTO space_managers (id, space_id, user_id, role, assigned_by, created_at) VALUES ('m1', 'sala', 'joana', 'maintainer', 'admin', '${T}');
    INSERT INTO audit_logs (id, user_id, action_type, timestamp, details) VALUES
      ('a1', 'admin', 'invitation.created', '${T}', 'Convite criado para ${EMAIL}'),
      ('a2', 'admin', 'assign_space_manager', '${T}', 'Atribuiu ${NAME} como maintainer para o espaço B1-01'),
      ('a3', 'joana', 'view_space_availability', '${T}', 'Consultou disponibilidade'),
      ('a4', 'joana', 'create_reservation', '${T}', '${NAME} reservou o espaço B1-01 para Outra Pessoa'),
      ('a5', 'admin', 'create_reservation', '${T}', 'Admin reservou o espaço B1-01 para ${NAME}');
    INSERT INTO reservations (id, space_id, user_id, created_by, requester_user_id, requester_contact, date, time_slot, start_time, end_time, status, created_at, updated_at)
      VALUES ('res1', 'sala', 'admin', 'admin', 'joana', '${CONTACT}', '2026-01-02', 'morning', '08:00', '09:00', 'confirmed', '${T}', '${T}'),
             ('res2', 'sala', 'joana', 'joana', NULL, NULL, '2026-01-03', 'morning', '08:00', '09:00', 'confirmed', '${T}', '${T}');
  `);
}

function dumpDatabase(): string {
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  return JSON.stringify(tables.map(({ name }) => raw.prepare(`SELECT * FROM "${name}"`).all()));
}

const countOf = (sql: string) => raw.prepare(sql).get()?.n;

describe.skipIf(!sqlite)('account deletion', () => {
  beforeEach(async () => {
    seed();
    await new UserAdminService(createDb(d1), {} as Env).deleteAccount('admin', 'joana');
  });

  it('leaves no name, e-mail, registration or contact of the person in any table', () => {
    const dump = dumpDatabase().toLowerCase();
    for (const value of [NAME, EMAIL, REGISTRATION, CONTACT]) expect(dump).not.toContain(value.toLowerCase());
  });

  it('keeps the reservations and the action history without identifying the person', () => {
    expect(countOf("SELECT count(*) n FROM reservations")).toBe(2);
    expect(raw.prepare("SELECT action_type FROM audit_logs WHERE user_id = 'joana'").all()).toEqual([
      expect.objectContaining({ action_type: 'create_reservation' }),
    ]);
  });

  it('keeps other names in the entries it redacts', () => {
    expect(raw.prepare("SELECT details FROM audit_logs WHERE id IN ('a4', 'a5') ORDER BY id").all()).toEqual([
      expect.objectContaining({ details: '[removido] reservou o espaço B1-01 para Outra Pessoa' }),
      expect.objectContaining({ details: 'Admin reservou o espaço B1-01 para [removido]' }),
    ]);
  });

  it('does not touch another account', () => {
    expect(raw.prepare("SELECT name, registration, deleted_at FROM users WHERE id = 'outra'").get()).toMatchObject({
      name: 'Outra Pessoa', registration: '998877', deleted_at: null,
    });
    expect(countOf("SELECT count(*) n FROM refresh_tokens WHERE user_id = 'outra'")).toBe(1);
  });

  it('refuses a still valid access token and does not write the data back', async () => {
    const payload = {
      sub: 'joana', name: NAME, email: EMAIL, registration: REGISTRATION, department: 'iaud',
      realm_access: { roles: ['ufcim-student'] },
    } as JwtPayload;

    await expect(new UserService(createDb(d1)).syncFromToken(payload)).rejects.toThrow('Conta excluída');
    expect(dumpDatabase()).not.toContain(NAME);
  });
});

describe.skipIf(!sqlite)('GET /spaces/:id/availability', () => {
  it('does not record who looked', async () => {
    seed();
    const before = countOf('SELECT count(*) n FROM audit_logs');
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('user', { sub: 'outra', realm_access: { roles: ['ufcim-student'] } } as JwtPayload);
      await next();
    });
    app.route('/spaces', spaceRoutes);

    const res = await app.request('/spaces/sala/availability?date=2026-01-02', {}, { DB: d1 } as Env);

    expect(res.status).toBe(200);
    expect(countOf('SELECT count(*) n FROM audit_logs')).toBe(before);
  });
});
