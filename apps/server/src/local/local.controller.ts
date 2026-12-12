import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OkDto } from '../auth/auth.dto.js';
import type { AuthUser } from '../auth/auth.types.js';
import { CurrentUser } from '../auth/decorators.js';
import { LocalSourceService } from './local-source.service.js';
import { LocalLinkInputDto, LocalStatusDto } from './local.dto.js';

@ApiTags('local')
@Controller()
export class LocalController {
  constructor(private readonly local: LocalSourceService) {}

  @Get('local/status')
  status(): LocalStatusDto {
    return this.local.status();
  }

  /** 맥의 프로젝트 폴더를 연결(또는 바꿈)하고 바로 확인한다. */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Put('projects/:id/local')
  async link(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: LocalLinkInputDto): Promise<OkDto> {
    await this.local.link(user.id, id, dto.path);
    return { ok: true };
  }

  /** [지금 확인]: lockfile 과 Node.js 버전이 바뀌었는지 바로 확인한다. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('projects/:id/local/sync')
  async sync(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<OkDto> {
    await this.local.requestSync(user.id, id);
    return { ok: true };
  }

  /** 연결 해제. 프로젝트와 지금까지의 결과는 남는다. */
  @Delete('projects/:id/local')
  async disconnect(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<OkDto> {
    await this.local.disconnect(user.id, id);
    return { ok: true };
  }
}
