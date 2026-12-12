import { Module } from '@nestjs/common';
import { ProjectModule } from '../project/project.module.js';
import { LocalSourceService } from './local-source.service.js';
import { LocalController } from './local.controller.js';

@Module({
  imports: [ProjectModule],
  controllers: [LocalController],
  providers: [LocalSourceService],
  exports: [LocalSourceService],
})
export class LocalModule {}
