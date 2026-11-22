import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AiService } from './ai.service';
import { AiController } from './ai.controller';
import { AiSettings, AiSettingsSchema } from './settings/ai-settings.schema';
import { AiSettingsController } from './settings/ai-settings.controller';
import { AiSettingsService } from './settings/ai-settings.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: AiSettings.name, schema: AiSettingsSchema },
    ]),
  ],
  controllers: [AiController, AiSettingsController],
  providers: [AiService, AiSettingsService],
  exports: [AiService],
})
export class AiModule { }
