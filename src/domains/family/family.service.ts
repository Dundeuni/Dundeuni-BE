import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  FamilyInvitation,
  FamilyInvitationAttempt,
  FamilyMember,
  FamilySyncMode,
  Prisma,
} from '@prisma/client';
import { createHmac, randomBytes, randomInt, scrypt } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { ApiError } from '../../common/http/api-error';
import { FamilyReauthentication } from './family-reauthentication';
import type { UpdateSharingSettingsDto } from './family.dto';
import { FamilyRepository } from './family.repository';
import { familySyncCutoffs } from './family-sync';

const sharingSelect = {
  textSharingEnabled: true,
  imageSharingEnabled: true,
  textSharingConsentVersion: true,
  imageSharingConsentVersion: true,
  textSharingConsentedAt: true,
  imageSharingConsentedAt: true,
} as const;

function sharingResponse(
  member: Prisma.FamilyMemberGetPayload<{ select: typeof sharingSelect }>,
  version: string | undefined,
) {
  const {
    textSharingEnabled,
    imageSharingEnabled,
    textSharingConsentedAt,
    imageSharingConsentedAt,
  } = member;
  return {
    textSharingEnabled,
    imageSharingEnabled,
    textSharingConsentedAt,
    imageSharingConsentedAt,
    sharingEnabled: textSharingEnabled && imageSharingEnabled,
    // There is no single consent event for two independent scopes.
    consentedAt: null,
    requiredConsentVersion: version ?? null,
  };
}

const INVITATION_TTL = 24 * 60 * 60 * 1000;
const ATTEMPT_WINDOW = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_REQUESTS = 20;
export const FAMILY_CAPACITY = 4;

type InvitationError = 'invalid' | 'alreadyJoined' | 'full';
type InvitationOutcome<T> =
  { data: T } | { error: InvitationError } | { retryAfterSeconds: number };

@Injectable()
export class FamilyService {
  constructor(
    private readonly repository: FamilyRepository,
    private readonly config: ConfigService,
    @Optional() private readonly reauthentication?: FamilyReauthentication,
  ) {}

  async getFamily(userId: string) {
    const membership = await this.repository.membership(userId);
    if (!membership) return null;
    const { family, role } = membership;
    return {
      familyId: family.id,
      familyName: family.name,
      role,
      ...this.capacity(family._count.members),
    };
  }

  async getDashboard(userId: string) {
    const family = await this.getFamily(userId);
    if (!family) throw this.memberRequired();
    const members = await this.repository.members(
      userId,
      this.syncCutoffs(),
      family.familyId,
    );
    if (!members.length) throw this.memberRequired();
    return { ...family, ...this.capacity(members.length), members };
  }

  async getMembers(userId: string) {
    const members = await this.repository.members(userId, this.syncCutoffs());
    if (!members.length) throw this.memberRequired();
    return members;
  }

  private syncCutoffs() {
    return familySyncCutoffs(
      new Date(),
      this.config.get<string>('FAMILY_DAILY_SYNC_HOUR_KST'),
    );
  }

  capacity(memberCount: number) {
    return {
      memberCount,
      maxMembers: FAMILY_CAPACITY,
      remainingSlots: Math.max(0, FAMILY_CAPACITY - memberCount),
    };
  }

  private createFamily(ownerId: string, familyName: string) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockUser(tx, ownerId);
      const existing = await tx.familyMember.findUnique({
        where: { userId: ownerId },
        include: { family: true },
      });
      if (existing?.role === 'ADMIN' && existing.family.ownerId === ownerId)
        return existing.family;
      if (existing) throw this.alreadyJoined();

      return tx.familyGroup.create({
        data: {
          ownerId,
          name: familyName,
          members: { create: { userId: ownerId, role: 'ADMIN', slot: 1 } },
        },
      });
    });
  }

  createFamilyForUser(ownerId: string, familyName: string) {
    return this.createFamily(ownerId, familyName);
  }

  provisionForVerifiedPayment(ownerId: string, familyName: string) {
    return this.createFamily(ownerId, familyName);
  }

  leaveFamily(userId: string) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockUser(tx, userId);
      const member = await tx.familyMember.findUnique({ where: { userId } });
      if (!member) throw this.memberRequired();
      if (member.role !== 'MEMBER') throw this.adminRequired();
      await this.repository.lockFamily(tx, member.familyId);
      const current = await tx.familyMember.findUnique({ where: { userId } });
      if (current?.role !== 'MEMBER' || current.familyId !== member.familyId)
        throw this.memberRequired();
      await tx.familyMember.delete({ where: { userId } });
      return { left: true };
    });
  }

  async getSharingSettings(userId: string) {
    return this.repository.transaction(async (tx) => {
      const member = await tx.familyMember.findUnique({
        where: { userId },
        select: sharingSelect,
      });
      if (!member) throw this.memberRequired();
      return sharingResponse(member, this.consentVersion());
    });
  }

  updateSharingSettings(
    userId: string,
    {
      sharingEnabled,
      textSharingEnabled,
      imageSharingEnabled,
      consentVersion,
    }: UpdateSharingSettingsDto,
  ) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockUser(tx, userId);
      const member = await tx.familyMember.findUnique({
        where: { userId },
        select: sharingSelect,
      });
      if (!member) throw this.memberRequired();
      if (sharingEnabled !== undefined) {
        if (
          textSharingEnabled !== undefined ||
          imageSharingEnabled !== undefined
        )
          throw new ApiError(
            400,
            'COMMON400',
            '통합 설정과 유형별 설정을 함께 보낼 수 없습니다.',
          );
        textSharingEnabled = imageSharingEnabled = sharingEnabled;
      }
      if (textSharingEnabled === undefined && imageSharingEnabled === undefined)
        throw new ApiError(400, 'COMMON400', '변경할 공유 유형이 필요합니다.');

      const currentVersion = this.consentVersion();
      if (textSharingEnabled || imageSharingEnabled) {
        if (!currentVersion)
          throw new ApiError(
            503,
            'COMMON503',
            '공유 동의 안내 버전이 준비되지 않았습니다.',
          );
        if (consentVersion !== currentVersion)
          throw new ApiError(
            400,
            'COMMON400',
            '현재 공유 안내에 대한 동의가 필요합니다.',
          );
      }

      // A legacy ON can only acknowledge two active, current grants. Never restore withdrawn consent.
      if (sharingEnabled === true) {
        if (
          !member.textSharingEnabled ||
          !member.imageSharingEnabled ||
          !member.textSharingConsentedAt ||
          !member.imageSharingConsentedAt ||
          member.textSharingConsentVersion !== currentVersion ||
          member.imageSharingConsentVersion !== currentVersion
        )
          throw new ApiError(
            400,
            'COMMON400',
            '앱을 업데이트하고 유형별로 공유에 동의해 주세요.',
          );
        return sharingResponse(member, currentVersion);
      }
      const now = new Date();
      const result = await tx.familyMember.update({
        where: { userId },
        data: {
          textSharingEnabled,
          imageSharingEnabled,
          ...(textSharingEnabled &&
            !member.textSharingEnabled && {
              textSharingConsentedAt: member.textSharingConsentedAt ?? now,
              textSharingConsentVersion: currentVersion,
            }),
          ...(imageSharingEnabled &&
            !member.imageSharingEnabled && {
              imageSharingConsentedAt: member.imageSharingConsentedAt ?? now,
              imageSharingConsentVersion: currentVersion,
            }),
        },
        select: sharingSelect,
      });
      return sharingResponse(result, currentVersion);
    });
  }

  async getSafeCode(userId: string) {
    const member = await this.repository.safeCode(userId);
    if (!member) throw this.memberRequired();
    return this.safeCodeStatus(member.family.safeCode, member.family.syncMode);
  }

  async updateSafeCode(
    userId: string,
    {
      questionId,
      questionText,
      answer,
    }: { questionId: string; questionText: string; answer: string },
    headers: Readonly<IncomingHttpHeaders>,
  ) {
    const member = await this.repository.membership(userId);
    if (member?.role !== 'ADMIN') throw this.adminRequired();
    if (!this.reauthentication)
      throw new ApiError(
        503,
        'COMMON503',
        '암구호 변경에 필요한 재인증이 준비되지 않았습니다.',
      );
    if (
      !(await this.reauthentication.verifySafeCodeWrite(
        userId,
        member.family.id,
        headers,
      ))
    )
      throw new ApiError(
        403,
        'COMMON403',
        '암구호 변경에 필요한 재인증이 확인되지 않았습니다.',
      );

    const salt = randomBytes(16);
    const hash = await new Promise<Buffer>((resolve, reject) => {
      scrypt(answer, salt, 64, (error, key) =>
        error ? reject(error) : resolve(key),
      );
    });
    const answerHash = `scrypt-v1:${salt.toString('hex')}:${hash.toString('hex')}`;

    return this.repository.transaction(async (tx) => {
      const familyId = await this.lockAdminFamily(tx, userId);
      if (familyId !== member.family.id) throw this.adminRequired();
      const safeCode = await tx.familySafeCode.upsert({
        where: { familyId },
        create: { familyId, questionId, questionText, answerHash },
        update: { questionId, questionText, answerHash },
        select: { questionId: true, questionText: true, updatedAt: true },
      });
      const family = await tx.familyGroup.findUniqueOrThrow({
        where: { id: familyId },
        select: { syncMode: true },
      });
      return this.safeCodeStatus(safeCode, family.syncMode);
    });
  }

  private safeCodeStatus(
    safeCode: {
      questionId: string;
      questionText: string;
      updatedAt: Date;
    } | null,
    syncMode: FamilySyncMode,
  ) {
    return {
      configured: safeCode !== null,
      questionId: safeCode?.questionId ?? null,
      questionText: safeCode?.questionText ?? null,
      updatedAt: safeCode?.updatedAt ?? null,
      syncMode,
    };
  }

  async getSyncSettings(userId: string) {
    const membership = await this.repository.membership(userId);
    if (!membership) throw this.memberRequired();
    return { syncMode: membership.family.syncMode };
  }

  setSyncSettings(userId: string, syncMode: FamilySyncMode) {
    return this.repository.transaction(async (tx) => {
      const familyId = await this.lockAdminFamily(tx, userId);
      return tx.familyGroup.update({
        where: { id: familyId },
        data: { syncMode },
        select: { syncMode: true },
      });
    });
  }

  notificationSettings(
    userId: string,
    settings?: Pick<
      FamilyMember,
      | 'dangerNotificationsEnabled'
      | 'cautionNotificationsEnabled'
      | 'sosNotificationsEnabled'
    >,
  ) {
    const select = {
      dangerNotificationsEnabled: true,
      cautionNotificationsEnabled: true,
      sosNotificationsEnabled: true,
    } as const;
    return this.repository.transaction(async (tx) => {
      if (settings) {
        await this.repository.lockUser(tx, userId);
        const result = await tx.familyMember.updateMany({
          where: { userId },
          data: settings,
        });
        if (!result.count) throw this.memberRequired();
      }
      const member = await tx.familyMember.findUnique({
        where: { userId },
        select,
      });
      if (!member) throw this.memberRequired();
      return member;
    });
  }

  private consentVersion() {
    return this.config.get<string>('FAMILY_SHARING_CONSENT_VERSION')?.trim();
  }

  disconnectMember(adminId: string, memberId: string) {
    return this.repository.transaction(async (tx) => {
      await this.repository.lockUser(tx, memberId);
      const familyId = await this.lockAdminFamily(tx, adminId);
      const result = await tx.familyMember.deleteMany({
        where: { userId: memberId, familyId, role: 'MEMBER' },
      });
      return result.count === 1;
    });
  }

  issueInvitation(userId: string) {
    return this.repository.transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(34002)`;
      const familyId = await this.lockAdminFamily(tx, userId);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + INVITATION_TTL);
      const previous = await tx.familyInvitation.findUnique({
        where: { activeGroup: familyId },
      });
      await this.repository.revokeExpired(tx, now);
      if (previous && previous.expiresAt > now)
        await this.revoke(tx, previous.id, now);

      for (let attempt = 0; attempt < 64; attempt++) {
        const code = `DN-${String(randomInt(10_000)).padStart(4, '0')}-FAM`;
        const activeCode = this.digest('invitation', code);
        if (activeCode === previous?.activeCode) continue;
        const [invitation] = await tx.familyInvitation.createManyAndReturn({
          data: { familyId, activeGroup: familyId, activeCode, expiresAt },
          skipDuplicates: true,
        });
        if (invitation) return { invitationId: invitation.id, code, expiresAt };
      }
      throw new ApiError(
        503,
        'COMMON503',
        '새 초대 코드를 발급할 수 없습니다.',
      );
    });
  }

  revokeInvitation(userId: string, invitationId: string) {
    return this.repository.transaction(async (tx) => {
      const familyId = await this.lockAdminFamily(tx, userId);
      return this.revoke(tx, invitationId, new Date(), familyId);
    });
  }

  verifyInvitation(userId: string, ip: string, code: string) {
    return this.checkInvitation(userId, ip, code, async (tx, invitation) => {
      const family = await tx.familyGroup.findUniqueOrThrow({
        where: { id: invitation.familyId },
        select: {
          name: true,
          ownerId: true,
          _count: { select: { members: true } },
        },
      });
      return {
        data: {
          familyName: family.name,
          ownerId: family.ownerId,
          memberCount: family._count.members,
          expiresAt: invitation.expiresAt,
        },
      };
    });
  }

  acceptInvitation(userId: string, ip: string, code: string) {
    return this.checkInvitation<FamilyMember>(
      userId,
      ip,
      code,
      async (tx, invitation) => {
        await this.repository.lockUser(tx, userId);
        await this.repository.lockFamily(tx, invitation.familyId);

        const now = new Date();
        const active = await tx.familyInvitation.findUnique({
          where: { id: invitation.id },
        });
        if (!active?.activeGroup || active.expiresAt <= now)
          return { error: 'invalid' };

        if (await tx.familyMember.findUnique({ where: { userId } }))
          return { error: 'alreadyJoined' };

        const members = await tx.familyMember.findMany({
          where: { familyId: invitation.familyId },
          select: { slot: true },
        });
        const slot = [2, 3, 4].find((available) =>
          members.every((member) => member.slot !== available),
        );
        if (slot === undefined) return { error: 'full' };

        await tx.familyInvitation.update({
          where: { id: invitation.id },
          data: { activeGroup: null, usedAt: now },
        });
        const member = await tx.familyMember.create({
          data: { userId, familyId: invitation.familyId, role: 'MEMBER', slot },
        });
        return { data: member };
      },
    );
  }

  private async checkInvitation<T>(
    userId: string,
    ip: string,
    code: string,
    action: (
      tx: Prisma.TransactionClient,
      invitation: FamilyInvitation,
    ) => Promise<InvitationOutcome<T>>,
  ): Promise<InvitationOutcome<T>> {
    return this.repository.transaction(async (tx) => {
      const now = new Date();
      const keys = [
        this.digest('account', userId),
        this.digest('ip', ip),
      ].sort();
      const limits: FamilyInvitationAttempt[] = [];
      for (const key of keys) {
        const [limit] = await tx.$queryRaw<FamilyInvitationAttempt[]>`
          INSERT INTO family_invitation_attempts ("key", "windowEndsAt")
          VALUES (${key}, ${new Date(now.getTime() + ATTEMPT_WINDOW)})
          ON CONFLICT ("key") DO UPDATE SET "key" = EXCLUDED."key"
          RETURNING *
        `;
        limits.push(limit);
      }

      const checkedAt = new Date();
      const blocks = limits.map((limit) =>
        Math.max(
          limit.blockedUntil?.getTime() ?? 0,
          limit.requests >= MAX_REQUESTS ? limit.windowEndsAt.getTime() : 0,
        ),
      );
      const remaining = Math.max(...blocks) - checkedAt.getTime();
      if (remaining > 0)
        return { retryAfterSeconds: Math.ceil(remaining / 1000) };

      const invitation = /^DN-[0-9]{4}-FAM$/.test(code)
        ? await tx.familyInvitation.findUnique({
            where: { activeCode: this.digest('invitation', code) },
          })
        : null;
      const outcome =
        invitation?.activeGroup && invitation.expiresAt > checkedAt
          ? await action(tx, invitation)
          : ({ error: 'invalid' } as const);

      const failed = 'error' in outcome && outcome.error === 'invalid';
      const finishedAt = new Date();
      let retryAfterSeconds = 0;
      for (const limit of limits) {
        const reset =
          limit.windowEndsAt <= checkedAt ||
          (limit.blockedUntil !== null && limit.blockedUntil <= checkedAt);
        const failures = (reset ? 0 : limit.failures) + Number(failed);
        const blockedUntil =
          failed && failures >= MAX_FAILURES
            ? new Date(finishedAt.getTime() + ATTEMPT_WINDOW)
            : null;
        await tx.familyInvitationAttempt.update({
          where: { key: limit.key },
          data: {
            windowEndsAt: reset
              ? new Date(checkedAt.getTime() + ATTEMPT_WINDOW)
              : limit.windowEndsAt,
            requests: (reset ? 0 : limit.requests) + 1,
            failures,
            blockedUntil,
          },
        });
        if (blockedUntil) retryAfterSeconds = ATTEMPT_WINDOW / 1000;
      }
      return retryAfterSeconds ? { retryAfterSeconds } : outcome;
    });
  }

  private digest(scope: string, value: string) {
    const key = this.config.get<string>('FAMILY_INVITATION_SECRET');
    if (!key || Buffer.byteLength(key) < 32)
      throw new ApiError(
        503,
        'COMMON503',
        '초대 코드 설정이 준비되지 않았습니다.',
      );
    return createHmac('sha256', key)
      .update(scope)
      .update('\0')
      .update(value)
      .digest('hex');
  }

  private async lockAdminFamily(tx: Prisma.TransactionClient, userId: string) {
    const member = await tx.familyMember.findUnique({ where: { userId } });
    if (member?.role !== 'ADMIN') throw this.adminRequired();
    await this.repository.lockFamily(tx, member.familyId);
    const current = await tx.familyMember.findUnique({ where: { userId } });
    if (current?.role !== 'ADMIN' || current.familyId !== member.familyId)
      throw this.adminRequired();
    return current.familyId;
  }

  private revoke(
    tx: Prisma.TransactionClient,
    id: string,
    now: Date,
    familyId?: string,
  ) {
    return tx.familyInvitation.updateMany({
      where: { id, familyId, activeGroup: { not: null } },
      data: { activeGroup: null, revokedAt: now },
    });
  }

  private alreadyJoined() {
    return new ApiError(
      409,
      'COMMON409',
      '이미 가족 그룹에 소속되어 있습니다.',
    );
  }

  private memberRequired() {
    return new ApiError(403, 'COMMON403', '가족 구성원 권한이 필요합니다.');
  }

  private adminRequired() {
    return new ApiError(403, 'COMMON403', '가족 관리자 권한이 필요합니다.');
  }
}
