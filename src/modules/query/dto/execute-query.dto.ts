import { IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';

export class ExecuteQueryDto {
  @IsString()
  sql: string;
}

export class ExecuteQueryLimitedDto {
  @IsString()
  sql: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(10000, { message: 'El límite no puede ser mayor que 10000.' })
  limit?: number;
}
