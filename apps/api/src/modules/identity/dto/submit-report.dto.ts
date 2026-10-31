import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { REPORT_CATEGORIES, REPORT_COMMENT_MAX, isReportCategory } from '@moshimoshi/shared';
import type { ReportCategory } from '@moshimoshi/shared';

/**
 * Spec 023: a post-call rating.
 *
 * The category is a closed set (RF-15). The number is validated by the shared
 * E.164 contract, so a malformed value cannot reach the aggregation.
 */
export class SubmitReportDto {
  @ApiProperty({ description: 'Número reportado en formato E.164.' })
  @IsString()
  phoneNumber!: string;

  @ApiProperty({ enum: [...REPORT_CATEGORIES], description: 'Categoría del reporte.' })
  @IsIn([...REPORT_CATEGORIES], {
    message: 'La categoría debe ser Cobranza, Ventas, Fraude o Delivery.',
  })
  category!: ReportCategory;

  @ApiProperty({ required: false, maxLength: REPORT_COMMENT_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(REPORT_COMMENT_MAX, {
    message: `El comentario no puede superar los ${REPORT_COMMENT_MAX} caracteres.`,
  })
  comment?: string;
}

/** Exported for the controller's guard: keeps the DTO and the shared set aligned. */
export function isValidReportCategory(value: unknown): value is ReportCategory {
  return isReportCategory(value);
}
