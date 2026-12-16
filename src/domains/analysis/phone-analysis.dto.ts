import { ApiProperty } from '@nestjs/swagger';
import { Allow } from 'class-validator';
export { normalizePhone } from './phone-number-normalization';

export class PhoneAnalysisRequestDto {
  @Allow()
  @ApiProperty({
    example: '010-1234-5678',
    description: '한국 휴대전화/일반전화. 공백·하이픈 제거 후 검증',
  })
  phoneNumber!: string;
}
export class PhoneAnalysisResponseDto {
  @ApiProperty({ format: 'uuid' })
  analysisId!: string;
  @ApiProperty({ enum: ['COMPLETED'] })
  status!: 'COMPLETED';
}
