import { AnalysisModule } from './domains/analysis/analysis.module';
import { FamilyModule } from './domains/family/family.module';
import { AuthModule } from './domains/auth/auth.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthModule } from './common/health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    AuthModule,
    AnalysisModule,
    FamilyModule,
  ],
})
export class AppModule {}
