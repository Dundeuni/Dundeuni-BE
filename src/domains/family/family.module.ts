import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { FamilyRepository } from './family.repository';
import { FamilyService } from './family.service';

@Module({
  providers: [PrismaService, FamilyRepository, FamilyService],
  exports: [FamilyService],
})
export class FamilyModule {}
