import { ApiProperty } from '@nestjs/swagger';
import { FamilyRole, FamilySyncMode } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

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

  @ApiProperty({ enum: FamilyRole })
  role!: FamilyRole;

  @ApiProperty()
  joinedAt!: Date;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'IMMEDIATE 모드에서 본인이 공유한 보관 기간 내 최신 완료 검사 시각',
  })
  recentAnalysisAt!: Date | null;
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

export class JoinedFamilyDto {
  @ApiProperty({ format: 'uuid' })
  familyId!: string;

  @ApiProperty({ enum: FamilyRole, example: 'MEMBER' })
  role!: FamilyRole;

  @ApiProperty({ example: false })
  sharingEnabled!: boolean;
}

export class UpdateSharingSettingsDto {
  @ApiProperty()
  @IsBoolean()
  sharingEnabled!: boolean;

  @ApiProperty({
    required: false,
    description: '공유 ON 요청에 필요한 현재 안내 동의 버전',
  })
  @ValidateIf((dto: UpdateSharingSettingsDto) => dto.sharingEnabled)
  @IsString()
  @MaxLength(100)
  consentVersion?: string;
}

export class SharingSettingsDto {
  @ApiProperty()
  sharingEnabled!: boolean;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  consentedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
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
