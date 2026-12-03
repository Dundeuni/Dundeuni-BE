import { Module } from '@nestjs/common';
import { AccessTokenGuard } from '../../common/auth/access-token.guard';
import { FamilyController } from './family.controller';
import { PrismaService } from '../../prisma/prisma.service';
import { FamilyRepository } from './family.repository';
import { FamilyService } from './family.service';

@Module({
  controllers: [FamilyController],
  providers: [PrismaService, FamilyRepository, FamilyService, AccessTokenGuard],
  exports: [FamilyService],
})
export class FamilyModule {}
