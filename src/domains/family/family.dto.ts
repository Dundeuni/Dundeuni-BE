import { ApiProperty } from '@nestjs/swagger';
import { FamilyRole, FamilySyncMode } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  Matches,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateFamilyDto {
  @ApiProperty({ example: '든든이 가족', maxLength: 100 })
  @IsString()
  @MaxLength(100)
  name!: string;
}

export class DisconnectMemberDto {
  @ApiProperty()
  disconnected!: boolean;
}

export class InvitationCodeDto {
  @ApiProperty({ example: 'DN-8842-FAM', pattern: '^DN-[0-9]{4}-FAM$' })
  @IsString()
  @MaxLength(64)
  code!: string;
}

export class FamilyCapacityDto {
  @ApiProperty({ example: 2 })
  memberCount!: number;

  @ApiProperty({ example: 4 })
  maxMembers!: number;

  @ApiProperty({ example: 2 })
  remainingSlots!: number;
}

export class FamilyDto extends FamilyCapacityDto {
  @ApiProperty({ format: 'uuid' })
  familyId!: string;

  @ApiProperty()
  familyName!: string;

  @ApiProperty({ enum: FamilyRole })
  role!: FamilyRole;
}

export class FamilyMemberDto {
  @ApiProperty()
  memberId!: string;

  @ApiProperty({ description: '사용자 계정의 nickname' })
  name!: string;

  @ApiProperty({ enum: FamilyRole })
  role!: FamilyRole;

  @ApiProperty()
  joinedAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      '동의한 유형 중 동기화 및 보관 조건을 만족하는 최신 완료 검사 시각',
  })
  recentAnalysisAt!: Date | null;

  @ApiProperty({ enum: ['SAFE', 'CAUTION', 'DANGER'], nullable: true })
  recentRiskLevel!: 'SAFE' | 'CAUTION' | 'DANGER' | null;

  @ApiProperty({ enum: ['PROTECTED', 'CAUTION', 'DANGER'], nullable: true })
  protectionStatus!: 'PROTECTED' | 'CAUTION' | 'DANGER' | null;
}

export class FamilyDashboardDto extends FamilyDto {
  @ApiProperty({ type: [FamilyMemberDto] })
  members!: FamilyMemberDto[];
}

export class IssuedInvitationDto {
  @ApiProperty({ format: 'uuid' })
  invitationId!: string;

  @ApiProperty({ example: 'DN-8842-FAM', pattern: '^DN-[0-9]{4}-FAM$' })
  code!: string;

  @ApiProperty()
  expiresAt!: Date;
}

export class VerifiedInvitationDto extends FamilyCapacityDto {
  @ApiProperty()
  familyName!: string;

  @ApiProperty()
  expiresAt!: Date;
}

class SharingFlagsDto {
  @ApiProperty({
    deprecated: true,
    description:
      '두 유형이 모두 ON일 때만 true. 일부 공유는 개별 필드로 확인합니다.',
  })
  sharingEnabled!: boolean;

  @ApiProperty({ default: false })
  textSharingEnabled!: boolean;

  @ApiProperty({ default: false })
  imageSharingEnabled!: boolean;
}

export class JoinedFamilyDto extends SharingFlagsDto {
  @ApiProperty({ format: 'uuid' })
  familyId!: string;

  @ApiProperty({ enum: FamilyRole, example: 'MEMBER' })
  role!: FamilyRole;
}

export class UpdateSharingSettingsDto {
  @ApiProperty({
    required: false,
    deprecated: true,
    description:
      '유형별 필드와 혼용 금지. false는 모두 철회, true는 두 유형이 이미 현재 버전으로 동의된 경우에만 유지',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  sharingEnabled?: boolean;

  @ApiProperty({ required: false, example: true })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  textSharingEnabled?: boolean;

  @ApiProperty({ required: false, example: false })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean()
  imageSharingEnabled?: boolean;

  @ApiProperty({
    required: false,
    example: 'family-v2',
    description: '하나라도 true이면 GET에서 받은 requiredConsentVersion 필수',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @MaxLength(100)
  consentVersion?: string;
}

export class SharingSettingsDto extends SharingFlagsDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    deprecated: true,
    description: '통합 동의 시각이 없어 항상 null',
  })
  consentedAt!: null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  textSharingConsentedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  imageSharingConsentedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true, example: 'family-v2' })
  requiredConsentVersion!: string | null;
}

export class SyncSettingsDto {
  @ApiProperty({ enum: FamilySyncMode })
  @IsEnum(FamilySyncMode)
  syncMode!: FamilySyncMode;
}

export class NotificationSettingsDto {
  @ApiProperty({ default: false })
  @IsBoolean()
  dangerNotificationsEnabled!: boolean;

  @ApiProperty({ default: false })
  @IsBoolean()
  cautionNotificationsEnabled!: boolean;

  @ApiProperty({ default: false })
  @IsBoolean()
  sosNotificationsEnabled!: boolean;
}

export class UpdateSafeCodeDto {
  @ApiProperty({ maxLength: 100 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  questionId!: string;

  @ApiProperty({ maxLength: 200 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  questionText!: string;

  @ApiProperty({ writeOnly: true, maxLength: 128 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(128)
  answer!: string;
}

export class SafeCodeDto {
  @ApiProperty()
  configured!: boolean;

  @ApiProperty({ type: String, nullable: true })
  questionId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  questionText!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: Date | null;

  @ApiProperty({ enum: FamilySyncMode })
  syncMode!: FamilySyncMode;
}
