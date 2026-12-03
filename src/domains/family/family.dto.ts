import { ApiProperty } from '@nestjs/swagger';
import { FamilyRole } from '@prisma/client';
import { IsString, MaxLength } from 'class-validator';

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
