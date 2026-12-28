import { eq, and, isNull, inArray, or, sql } from 'drizzle-orm';
import {
  auditLogs,
  invitationRequests,
  invitations,
  notifications,
  recurrences,
  refreshTokens,
  reservations,
  spaceManagers,
  userCredentials,
  users,
} from '@/db/schema';
import type { Database } from '@/db/client';
import type { Env } from '@/types/env';
import type { UserRole } from '@/types/auth';
import { ForbiddenError, NotFoundError } from '@/middleware/error-handler';
import { AuditLogService } from '@/services/audit-log.service';
import { InvitationService } from '@/services/invitation.service';
import { UserService } from '@/services/user.service';

type User = typeof users.$inferSelect;

const ERASED_NAME = 'Usuário excluído';
const ERASED_TEXT = '[removido]';

export class UserAdminService {
  private auditLog: AuditLogService;

  constructor(
    private db: Database,
    private env: Env
  ) {
    this.auditLog = new AuditLogService(db);
  }

  async changeRole(actorId: string, userId: string, newRole: UserRole): Promise<User> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new NotFoundError('User');
    if (user.isMasterAdmin) {
      throw new ForbiddenError('Não é possível alterar o papel do administrador principal');
    }

    const now = new Date().toISOString();
    const [updated] = await this.db
      .update(users)
      .set({ role: newRole, updatedAt: now })
      .where(eq(users.id, userId))
      .returning();

    await this.auditLog.log(actorId, 'user.role.changed', userId, 'user', `Papel alterado para ${newRole}`);
    return updated;
  }

  async setDisabled(actorId: string, userId: string, disabled: boolean): Promise<User> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new NotFoundError('User');
    if (user.isMasterAdmin) {
      throw new ForbiddenError('Não é possível desativar o administrador principal');
    }

    const now = new Date().toISOString();
    const [updated] = await this.db
      .update(users)
      .set({ disabledAt: disabled ? now : null, updatedAt: now })
      .where(eq(users.id, userId))
      .returning();

    if (disabled) {
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)));
    }

    await this.auditLog.log(
      actorId,
      'user.disabled',
      userId,
      'user',
      disabled ? 'Conta desativada' : 'Conta reativada'
    );
    return updated;
  }

  async resetPassword(actorId: string, userId: string): Promise<{ token: string; url: string }> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new NotFoundError('User');

    const invService = new InvitationService(this.db, this.env);
    const { token, url } = await invService.create({
      inviterId: actorId,
      email: user.email,
      name: user.name,
      role: user.role as UserRole,
      department: user.department,
      registration: user.registration,
      ttlHours: 24,
      purpose: 'reset',
    });

    await this.auditLog.log(actorId, 'user.password.reset', userId, 'user');
    return { token, url };
  }

  async deleteAccount(actorId: string, userId: string): Promise<void> {
    const actor = await new UserService(this.db).getById(actorId);
    if (!actor.isMasterAdmin) {
      throw new ForbiddenError('Apenas o administrador principal pode excluir usuários');
    }

    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new NotFoundError('User');
    if (user.isMasterAdmin) {
      throw new ForbiddenError('Não é possível excluir o administrador principal');
    }
    if (actorId === userId) {
      throw new ForbiddenError('Não é possível excluir a própria conta');
    }

    await this.erasePersonalData(user);
    await this.auditLog.log(actorId, 'user.deleted', userId, 'user', 'Conta excluída e dados pessoais removidos');
  }

  private async erasePersonalData(user: User): Promise<void> {
    const now = new Date().toISOString();
    const email = user.email.toLowerCase();
    const bookedBy = `${user.name} reservou `;
    const bookedFor = ` para ${user.name}`;
    const ownInvitations = or(eq(sql`lower(${invitations.email})`, email), eq(invitations.acceptedUserId, user.id));

    await this.db.batch([
      this.db.delete(invitationRequests).where(
        or(
          eq(sql`lower(${invitationRequests.email})`, email),
          inArray(
            invitationRequests.invitationId,
            this.db.select({ id: invitations.id }).from(invitations).where(ownInvitations)
          )
        )
      ),
      this.db.delete(invitations).where(ownInvitations),
      this.db.delete(refreshTokens).where(eq(refreshTokens.userId, user.id)),
      this.db.delete(userCredentials).where(eq(userCredentials.userId, user.id)),
      this.db.delete(notifications).where(eq(notifications.userId, user.id)),
      this.db.delete(spaceManagers).where(eq(spaceManagers.userId, user.id)),
      this.db
        .delete(auditLogs)
        .where(and(eq(auditLogs.userId, user.id), eq(auditLogs.actionType, 'view_space_availability'))),
      this.db
        .update(auditLogs)
        .set({ details: sql`replace(${auditLogs.details}, ${email}, ${ERASED_TEXT})` })
        .where(sql`instr(${auditLogs.details}, ${email}) > 0`),
      this.db
        .update(auditLogs)
        .set({ details: sql`replace(${auditLogs.details}, ${user.name}, ${ERASED_TEXT})` })
        .where(
          or(
            sql`instr(${auditLogs.details}, ${`Atribuiu ${user.name} como `}) > 0`,
            sql`instr(${auditLogs.details}, ${bookedBy}) > 0`,
            sql`substr(${auditLogs.details}, ${-bookedFor.length}) = ${bookedFor}`
          )
        ),
      this.db
        .update(notifications)
        .set({ message: sql`replace(${notifications.message}, ${user.name}, ${ERASED_TEXT})` })
        .where(sql`instr(${notifications.message}, ${bookedBy}) > 0`),
      this.db.update(reservations).set({ requesterContact: null }).where(eq(reservations.requesterUserId, user.id)),
      this.db.update(recurrences).set({ requesterContact: null }).where(eq(recurrences.requesterUserId, user.id)),
      this.db
        .update(users)
        .set({
          name: ERASED_NAME,
          email: `${user.id}@excluido.invalid`,
          registration: null,
          deletedAt: now,
          disabledAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, user.id)),
    ]);
  }

  async revokeAllSessions(actorId: string, userId: string): Promise<{ revoked: number }> {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new NotFoundError('User');

    const now = new Date().toISOString();
    const result = await this.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt)))
      .returning();

    await this.auditLog.log(
      actorId,
      'user.sessions.revoked',
      userId,
      'user',
      `${result.length} sessão(ões) revogada(s)`
    );
    return { revoked: result.length };
  }
}
