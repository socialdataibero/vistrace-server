import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AI_PROVIDER_IDS } from './ai-providers';
import type { AiProviderId } from './ai-providers';

export class TestAiConnectionDto {
  @IsIn(AI_PROVIDER_IDS)
  provider!: AiProviderId;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string;

  @IsOptional()
  @IsBoolean()
  useSavedKey?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  baseUrl?: string;
}

export class SaveAiSettingsDto {
  @IsIn(AI_PROVIDER_IDS)
  provider!: AiProviderId;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  model!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string;

  @IsOptional()
  @IsBoolean()
  useSavedKey?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  baseUrl?: string;

  @IsOptional()
  @IsInt()
  @Min(256)
  @Max(21333)
  maxOutputTokens?: number;

  @IsOptional()
  @IsIn(['low', 'medium', 'high'])
  reasoningEffort?: string;
}
