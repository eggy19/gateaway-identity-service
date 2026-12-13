import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  CurrentSession,
  CurrentUser,
} from '../../../shared/auth/decorators/current-user.decorator';
import { Public } from '../../../shared/auth/decorators/public.decorator';
import { PermissionExempt } from '../../../shared/auth/decorators/require-permission.decorator';
import { ResponseMessage } from '../../../shared/decorators/response-message.decorator';
import type { SessionInfo, SessionUser } from '../../../shared/auth/auth.types';
import { UserEntity } from '../../../shared/auth/entities/user.entity';
import { ActiveBranchService } from '../../role/services/active-branch.service';
import { ActiveContextService } from '../../role/services/active-context.service';
import { PlatformMenuService } from '../../role/services/platform-menu.service';
import { UserService } from '../../user/services/user.service';
import {
  AuthBranchesResponseDto,
  AuthUserResponseDto,
  SwitchActiveBranchDto,
} from '../dto/auth-user-response.dto';
import { LoginDto } from '../dto/login.dto';
import { AuthUserMapper } from '../mappers/auth-user.mapper';
import { SessionResponseDto } from '../dto/session-response.dto';
import { AuthService, LoginContext } from '../services/auth.service';

function extractContext(req: Request): LoginContext {
  return {
    ipAddress: req.ip ?? null,
    userAgent: req.headers['user-agent'] ?? null,
  };
}

/** Caller's own login/session endpoints: no `identity.*` permission (BR-D1C-01). */
@PermissionExempt()
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly userService: UserService,
    private readonly activeContextService: ActiveContextService,
    private readonly activeBranchService: ActiveBranchService,
    private readonly platformMenuService: PlatformMenuService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Login successful')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthUserResponseDto> {
    const user = await this.authService.login(dto, extractContext(req), res);
    return this.toAuthResponse(user);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Logout successful')
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ loggedOut: true }> {
    await this.authService.logout(req.headers, res);
    return { loggedOut: true };
  }

  @Get('me')
  async me(
    @CurrentUser() user: SessionUser,
    @CurrentSession() session: SessionInfo,
  ): Promise<AuthUserResponseDto> {
    const entity = await this.userService.findByIdOrThrow(user.id);
    return this.toAuthResponse(entity, session.id);
  }

  /** Effective branches + the session's active branch (Dynamic RBAC §8.1.4). */
  @Get('branches')
  async branches(
    @CurrentUser() user: SessionUser,
    @CurrentSession() session: SessionInfo,
  ): Promise<AuthBranchesResponseDto> {
    const active = await this.activeContextService.resolve(user.id, session.id);
    return {
      branches: active.effectiveBranches.map((branch) => ({ ...branch, isActive: true })),
      activeBranchId: active.context?.branchId ?? null,
    };
  }

  /** BR-AB-05: applies from the next request, no re-login. */
  @Put('active-branch')
  @ResponseMessage('Active branch switched')
  async switchActiveBranch(
    @Body() dto: SwitchActiveBranchDto,
    @CurrentUser() user: SessionUser,
    @CurrentSession() session: SessionInfo,
    @Req() req: Request & { requestId?: string },
  ): Promise<Pick<AuthUserResponseDto, 'context'>> {
    const active = await this.activeBranchService.switch(
      user.id,
      session.id,
      dto.branchId,
      req.requestId ?? null,
    );
    return { context: active.context };
  }

  @Get('session')
  getSession(@CurrentSession() session: SessionInfo): SessionResponseDto {
    return {
      id: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress ?? null,
      userAgent: session.userAgent ?? null,
      createdAt: session.createdAt,
      current: true,
    };
  }

  @Delete('session/:id')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Session revoked')
  async revokeSession(
    @Param('id') id: string,
    @CurrentUser() user: SessionUser,
    @Req() req: Request,
  ): Promise<{ revoked: true }> {
    await this.authService.revokeSession(id, user.id, req.headers);
    return { revoked: true };
  }

  /** `sessionId` is unknown right after login: a fresh session has no stored branch choice yet. */
  private async toAuthResponse(user: UserEntity, sessionId?: string): Promise<AuthUserResponseDto> {
    const active = await this.activeContextService.resolve(user.id, sessionId);
    const menus = await this.platformMenuService.findUserMenus(
      active.permissions,
      active.platformRoles.length > 0,
    );
    return AuthUserMapper.toResponse(user, active, menus);
  }
}
