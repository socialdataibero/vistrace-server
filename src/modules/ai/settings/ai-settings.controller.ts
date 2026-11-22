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
import { RolesGuard } from '../../../shared/auth/guards/roles.guard';
import { Roles } from '../../../shared/auth/roles.decorator';
import { UserRoleEnum } from '../../users/enums/user-role.enum';
import { SaveAiSettingsDto, TestAiConnectionDto } from './ai-settings.dto';
import { AiSettingsService } from './ai-settings.service';

interface AuthenticatedRequest {
  user?: { role?: string; username?: string };
}

@UseGuards(JwtAuthGuard)
@Controller('ai/settings')
export class AiSettingsController {
  constructor(private readonly service: AiSettingsService) {}

  /** Every signed-in user sees what is active; only admins see the details. */
  @Get()
  get(@Req() req: AuthenticatedRequest) {
    return this.service.getView(req.user?.role === UserRoleEnum.ADMIN);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRoleEnum.ADMIN)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Put()
  save(@Req() req: AuthenticatedRequest, @Body() dto: SaveAiSettingsDto) {
    return this.service.save(dto, String(req.user?.username ?? ''));
  }

  @UseGuards(RolesGuard)
  @Roles(UserRoleEnum.ADMIN)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Delete()
  remove() {
    return this.service.remove();
  }

  @UseGuards(RolesGuard)
  @Roles(UserRoleEnum.ADMIN)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('test')
  test(@Body() dto: TestAiConnectionDto) {
    return this.service.test(dto);
  }
}
