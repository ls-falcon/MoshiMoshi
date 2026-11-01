import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { REPORT_CATEGORIES } from '@moshimoshi/shared';
import type { ReportCategory } from '@moshimoshi/shared';

/**
 * Spec 023: a post-call rating.
 *
 * The category is a closed set (RF-15) and the call id is the only number-shaped
 * input: the backend derives the reported number from that call, so a client
 * cannot rate a number it never received a call from (RF-18).
 *
 * The comment has no length validator on purpose. RF-3 and the edge case are
 * explicit that an over-long comment is truncated before storage, never rejected
 * for length alone; `sanitizeReportComment` is the single place that enforces it.
 */
export class SubmitReportDto {
  @ApiProperty({ description: 'Llamada finalizada que se está calificando.' })
  @IsInt()
  @Min(1)
  callId!: number;

  @ApiProperty({ enum: [...REPORT_CATEGORIES], description: 'Categoría del reporte.' })
  @IsIn([...REPORT_CATEGORIES], {
    message: 'La categoría debe ser Cobranza, Ventas, Fraude o Delivery.',
  })
  category!: ReportCategory;

  @ApiProperty({ required: false, description: 'Comentario opcional; se recorta a 200 caracteres.' })
  @IsOptional()
  @IsString()
  comment?: string;
}
