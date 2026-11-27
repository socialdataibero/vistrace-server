import { Module } from '@nestjs/common';
import { CanvasesModule } from '../canvases/canvases.module';
import { TablesController } from './tables.controller';

@Module({
  imports: [CanvasesModule],
  controllers: [TablesController],
})
export class TablesModule {}
