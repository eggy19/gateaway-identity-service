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
  Query,
} from '@nestjs/common';
import type { ActorScope } from '../../../shared/auth/actor-scope';
import { Actor } from '../../../shared/auth/decorators/actor.decorator';
import { RequirePermission } from '../../../shared/auth/decorators/require-permission.decorator';
import { ResponseMessage } from '../../../shared/decorators/response-message.decorator';
import {
  RoleDetailResponseDto,
  RoleListItemResponseDto,
  RoleResponseDto,
} from '../dto/role-response.dto';
import { RoleStatusDto, RoleWriteDto } from '../dto/role-write.dto';
import { TenantScopeQueryDto } from '../dto/tenant-scope-query.dto';
import { RoleMapper } from '../mappers/role.mapper';
import { PlatformMenuService } from '../services/platform-menu.service';
import { RoleService } from '../services/role.service';
import type { MenuNode } from '../utils/menu-tree';

/** Tenant roles (Dynamic RBAC §8.1.2). Platform accounts pass `?tenantId=` on list/create. */
@Controller('roles')
export class RoleController {
  constructor(private readonly roleService: RoleService) {}

  @Get()
  @RequirePermission('identity.role.read')
  async findAll(
    @Query() query: TenantScopeQueryDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleListItemResponseDto[]> {
    const items = await this.roleService.findAll(actor, query.tenantId);
    return items.map((item) => RoleMapper.toListItem(item));
  }

  @Get(':id')
  @RequirePermission('identity.role.read')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Actor() actor: ActorScope,
  ): Promise<RoleDetailResponseDto> {
    return RoleMapper.toDetail(await this.roleService.findDetail(id, actor));
  }

  @Post()
  @RequirePermission('identity.role.create')
  @ResponseMessage('Role created successfully')
  async create(
    @Body() dto: RoleWriteDto,
    @Query() query: TenantScopeQueryDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleDetailResponseDto> {
    return RoleMapper.toDetail(await this.roleService.create(dto, actor, query.tenantId));
  }

  @Put(':id')
  @RequirePermission('identity.role.update')
  @ResponseMessage('Role updated successfully')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleWriteDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleDetailResponseDto> {
    return RoleMapper.toDetail(await this.roleService.update(id, dto, actor));
  }

  @Patch(':id/status')
  @RequirePermission('identity.role.update')
  @ResponseMessage('Role status updated successfully')
  async setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleStatusDto,
    @Actor() actor: ActorScope,
  ): Promise<RoleResponseDto> {
    return RoleMapper.toResponse(await this.roleService.setStatus(id, dto, actor));
  }

  @Delete(':id')
  @RequirePermission('identity.role.delete')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Role deleted successfully')
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @Actor() actor: ActorScope,
  ): Promise<{ deleted: true }> {
    await this.roleService.remove(id, actor);
    return { deleted: true };
  }
}

/** Role-matrix source: active TENANT menus with active tenant permissions (spec §8.1.2). */
@Controller('permissions')
export class PermissionController {
  constructor(private readonly menuService: PlatformMenuService) {}

  @Get()
  @RequirePermission('identity.role.read')
  findAll(): Promise<MenuNode[]> {
    return this.menuService.findTenantPermissionTree();
  }
}
