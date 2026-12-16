import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { FamilyController } from './family.controller';
import { PrismaService } from '../../prisma/prisma.service';
import { FamilyRepository } from './family.repository';
import { FamilyService } from './family.service';

@Module({
  imports: [AuthModule],
  controllers: [FamilyController],
  providers: [PrismaService, FamilyRepository, FamilyService],
  exports: [FamilyService],
})
export class FamilyModule {}
