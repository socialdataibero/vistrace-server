import { IsOptional, IsString } from "class-validator";

export class UpdateProfileDto {
  @IsOptional()
  @IsString({ message: 'NAME_MUST_BE_STRING' })
  name?: string;

  @IsOptional()
  @IsString({ message: 'LOGO_URL_MUST_BE_STRING' })
  logoUrl?: string;
}