import { AnalysisExpiryCleanupService } from './analysis-expiry-cleanup.service';
import { AnalysisExpiryRepository } from './analysis-expiry.repository';
import { AnalysisHistoryService } from './analysis-history.service';
import { AnalysisHistoryRepository } from './analysis-history.repository';
import { ImageHistorySummaryService } from './image-history-summary.service';
import { PhoneHistoryService } from './phone-history.service';
import { PhoneUsageService } from './phone-usage.service';
import { AnalysisHistoryController } from './analysis-history.controller';
import { GeminiOcrClient } from './gemini-ocr.client';
import { BoundedPhotoUploadInterceptor } from './photo-upload.interceptor';
import {
  HistoryController,
  HistoryDeleteController,
} from './history.controller';
import {
  PhotoSelectionController,
  PhotoSelectionGuard,
} from './photo-selection.controller';
import { PhotoSelectionService } from './photo-selection.service';
import { PhotoRegionDetector } from './photo-region.detector';
import { AnalysisSummaryRepository } from './analysis-summary.repository';
import { AnalysisSummaryWorker } from './analysis-summary.worker';
import { GeminiSummaryClient } from './gemini-summary.client';
import { HttpModule } from '@nestjs/axios';
import { PhoneAnalysisController } from './phone-analysis.controller';
import { PhoneAnalysisService } from './phone-analysis.service';
import { PhoneAnalysisRepository } from './phone-analysis.repository';
import { PhoneRiskService } from './phone-risk.service';
import { ApickPhoneProvider } from './apick-phone.provider';
import { UploadedImageCleanupInterceptor } from './uploaded-image-cleanup.interceptor';
import { AuthModule } from '../auth/auth.module';
import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { ConfigService } from '@nestjs/config';
import { TextAiWorkflowService } from './text-ai-workflow.service';
import {
  TEXT_ANALYSIS_PROVIDER,
  selectTextAnalysisProvider,
} from './http-text-analysis.provider';
import { MulterModule } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { RequestUserGuard } from '../../common/auth/request-user.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { AnalysisController } from './analysis.controller';
import { AnalysisRepository } from './analysis.repository';
import { selectImageAnalysisProvider } from './mock-image-analysis.provider';
import { AnalysisService } from './analysis.service';
import { AnalysisUsageService } from './analysis-usage.service';
import {
  IMAGE_ANALYSIS_PROVIDER,
  ImageAnalysisService,
} from './image-analysis.service';

@Module({
  imports: [
    HttpModule,
    AuthModule,
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const fileSize = Number(config.get<string>('ANALYSIS_MAX_FILE_BYTES'));
        if (!Number.isSafeInteger(fileSize) || fileSize <= 0)
          throw new Error('ANALYSIS_MAX_FILE_BYTES must be a positive integer');
        return {
          storage: memoryStorage(),
          limits: { fileSize, files: 1, fields: 2, parts: 3, fieldSize: 64 },
        };
      },
    }),
  ],
  controllers: [
    AnalysisHistoryController,
    HistoryController,
    HistoryDeleteController,
    AnalysisController,
    PhotoSelectionController,
    PhoneAnalysisController,
  ],
  providers: [
    AnalysisExpiryCleanupService,
    AnalysisExpiryRepository,
    AnalysisHistoryService,
    AnalysisHistoryRepository,
    ImageHistorySummaryService,
    PhoneHistoryService,
    PhoneUsageService,
    PhotoSelectionGuard,
    PhotoSelectionService,
    PhotoRegionDetector,
    PhoneAnalysisService,
    PhoneAnalysisRepository,
    PhoneRiskService,
    ApickPhoneProvider,
    UploadedImageCleanupInterceptor,
    PrismaService,
    RequestUserGuard,
    BoundedPhotoUploadInterceptor,
    AnalysisService,
    AnalysisSummaryRepository,
    AnalysisSummaryWorker,
    GeminiSummaryClient,
    TextAiWorkflowService,
    GeminiOcrClient,
    {
      provide: TEXT_ANALYSIS_PROVIDER,
      inject: [ConfigService],
      useFactory: selectTextAnalysisProvider,
    },
    AnalysisRepository,
    AnalysisUsageService,
    ImageAnalysisService,
    {
      provide: IMAGE_ANALYSIS_PROVIDER,
      inject: [ConfigService],
      useFactory: selectImageAnalysisProvider,
    },
  ],
})
export class AnalysisModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: Request, res: Response, next: NextFunction) => {
        res.locals.analysisStartedAt = Date.now();
        next();
      })
      .forRoutes(AnalysisController, PhotoSelectionController);
  }
}
