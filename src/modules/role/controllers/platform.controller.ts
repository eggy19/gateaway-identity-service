import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { Actor } from '../../../shared/auth/decorators/actor.decorator';
import { RequirePermission } from '../../../shared/auth/decorators/require-permission.decorator';
import { ResponseMessage } from '../../../shared/decorators/response-message.decorator';
import {
  ActiveFlagDto,
  CreateMenuDto,
  CreatePermissionDto,
  UpdateMenuDto,
  UpdatePermissionDto,
} from '../dto/platform-catalog.dto';
import {
  PermissionResponseDto,
  PlatformMenuResponseDto,
  RoleDetailResponseDto,
  RoleResponseDto,
} from '../dto/role-response.dto';
import { CreateTemplateDto, RoleStatusDto, UpdateTemplateDto } from '../dto/role-write.dto';
import { RoleMapper } from '../mappers/role.mapper';
import { PlatformMenuService } from '../services/platform-menu.service';
import { PlatformPermissionService } from '../services/platform-permission.service';
import { RoleTemplateService } from '../services/role-template.service';
import type { MenuNode } from '../utils/menu-tree';

/** CISO menu catalog (Dynamic RBAC §8.1.1). Platform-only permissions. */
@Controller('platform/menus')
export class PlatformMenuController {
  constructor(private readonly menuService: PlatformMenuService) {}

  @Get()
  @RequirePermission('identity.platform_menu.read')
  findTree(): Promise<MenuNode[]> {
    return this.menuService.findTree();
  }

  @Post()
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Menu created successfully')
  async create(
    @Body() dto: CreateMenuDto,
    @Actor() actor: ActorScope,
  ): Promise<PlatformMenuResponseDto> {
    return RoleMapper.toMenu(await this.menuService.create(dto, actor));
  }

  @Put(':id')
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Menu updated successfully')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMenuDto,
    @Actor() actor: ActorScope,
  ): Promise<PlatformMenuResponseDto> {
    return RoleMapper.toMenu(await this.menuService.update(id, dto, actor));
  }

  @Patch(':id/status')
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Menu status updated successfully')
  async setActive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActiveFlagDto,
    @Actor() actor: ActorScope,
  ): Promise<PlatformMenuResponseDto> {
    return RoleMapper.toMenu(await this.menuService.setActive(id, dto, actor));
  }

  @Delete(':id')
  @RequirePermission('identity.platform_menu.manage')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Menu deleted successfully')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Actor() actor: ActorScope,
  ): Promise<{ deleted: true }> {
    await this.menuService.remove(id, actor);
    return { deleted: true };
  }
}

@Controller('platform/permissions')
export class PlatformPermissionController {
  constructor(private readonly permissionService: PlatformPermissionService) {}

  @Post()
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Permission created successfully')
  async create(
    @Body() dto: CreatePermissionDto,
    @Actor() actor: ActorScope,
  ): Promise<PermissionResponseDto> {
    return RoleMapper.toPermission(await this.permissionService.create(dto, actor));
  }

  @Put(':id')
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Permission updated successfully')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePermissionDto,
    @Actor() actor: ActorScope,
  ): Promise<PermissionResponseDto> {
    return RoleMapper.toPermission(await this.permissionService.update(id, dto, actor));
  }

  @Patch(':id/status')
  @RequirePermission('identity.platform_menu.manage')
  @ResponseMessage('Permission status updated successfully')
  async setActive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActiveFlagDto,
    @Actor() actor: ActorScope,
  ): Promise<PermissionResponseDto> {
    return RoleMapper.toPermission(await this.permissionService.setActive(id, dto, actor));
  }
}

@Controller('platform/role-templates')
export class RoleTemplateController {
  constructor(private readonly templateService: RoleTemplateService) {}

  @Get()
  @RequirePermission('identity.role_template.manage')
  async findAll(): Promise<RoleDetailResponseDto[]> {
    return (await this.templateService.findAll()).map((detail) => RoleMapper.toDetail(detail));
  }

  @Post()
  @RequirePermission('identity.role_template.manage')
  @ResponseMessage('Role template created successfully')
  async create(
    @Body() dto: CreateTemplateDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleDetailResponseDto> {
    return RoleMapper.toDetail(await this.templateService.create(dto, actor));
  }

  @Put(':id')
  @RequirePermission('identity.role_template.manage')
  @ResponseMessage('Role template updated successfully')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTemplateDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleDetailResponseDto> {
    return RoleMapper.toDetail(await this.templateService.update(id, dto, actor));
  }

  @Patch(':id/status')
  @RequirePermission('identity.role_template.manage')
  @ResponseMessage('Role template status updated successfully')
  async setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleStatusDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleResponseDto> {
    return RoleMapper.toResponse(await this.templateService.setStatus(id, dto, actor));
  }
}
