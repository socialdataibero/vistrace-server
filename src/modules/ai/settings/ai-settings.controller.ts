import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../../shared/auth/jwt-auth.guard';
import type { AiRequestUser } from './ai-owner';
import { SaveAiSettingsDto, TestAiConnectionDto } from './ai-settings.dto';
import { AiSettingsService } from './ai-settings.service';

interface AuthenticatedRequest {
  user?: AiRequestUser;
}

// Every signed-in account reads and changes only its own settings: no role is
// needed, and the service scopes every call to the account in req.user.
@UseGuards(JwtAuthGuard)
@Controller('ai/settings')
export class AiSettingsController {
  constructor(private readonly service: AiSettingsService) {}

  @Get()
  get(@Req() req: AuthenticatedRequest) {
    return this.service.getView(req.user);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Put()
  save(@Req() req: AuthenticatedRequest, @Body() dto: SaveAiSettingsDto) {
    return this.service.save(dto, req.user);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Delete()
  remove(@Req() req: AuthenticatedRequest) {
    return this.service.remove(req.user);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('test')
  test(@Req() req: AuthenticatedRequest, @Body() dto: TestAiConnectionDto) {
    return this.service.test(dto, req.user);
  }
}
